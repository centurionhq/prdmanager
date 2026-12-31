//! What no route takes: `/collab` is tunnelled to `prdm-collab`, and everything else is not found.

use std::{net::SocketAddr, time::Duration};

use axum::{
    body::{Body, HttpBody},
    extract::{ConnectInfo, Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use hyper::upgrade::OnUpgrade;
use hyper_util::rt::TokioIo;
use reqwest::Url;

use crate::{
    api::{finish, SecurityHeaders},
    config::Config,
    error::ApiError,
    forwarded,
};

/// Headers that describe one connection, not the message (RFC 9110 §7.6.1).
const HOP_BY_HOP: [&str; 9] = [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

#[derive(Clone)]
struct Gateway {
    client: reqwest::Client,
    headers: Option<SecurityHeaders>,
    collab_upstream: Option<Url>,
    trust_proxy: bool,
}

pub(crate) fn router(config: &Config) -> Router {
    let client = reqwest::Client::builder()
        // Neither `HTTP_PROXY` nor a redirect may send the traffic anywhere else.
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .http1_only()
        // Plain HTTP to loopback: without this the certificates of the system are loaded, which is memory.
        .tls_certs_only([])
        // No overall timeout: the socket stays open for as long as both ends want.
        .connect_timeout(Duration::from_secs(5))
        .build()
        .expect("a client with no certificates has nothing that can fail to load");
    let gateway = Gateway {
        client,
        headers: config.api.as_ref().map(SecurityHeaders::new),
        collab_upstream: config.collab_upstream.clone(),
        trust_proxy: config.trust_proxy,
    };
    Router::new().fallback(forward).with_state(gateway)
}

async fn forward(
    State(gateway): State<Gateway>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    mut request: Request,
) -> Response {
    let Some(mut url) = gateway
        .collab_upstream
        .clone()
        .filter(|_| request.uri().path() == "/collab")
    else {
        let refusal = ApiError::not_found_because("route not found").into_response();
        return match gateway.headers {
            Some(headers) => finish(State(headers), refusal).await,
            None => refusal,
        };
    };
    url.set_path("/collab");
    url.set_query(request.uri().query());

    let websocket = request.method() == Method::GET
        && request
            .headers()
            .get(header::UPGRADE)
            .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"));
    let client_upgrade = request.extensions_mut().remove::<OnUpgrade>();

    let (parts, body) = request.into_parts();
    let mut headers = parts.headers;
    // With chunked framing, a length sent by the client is not to be believed.
    if headers.contains_key(header::TRANSFER_ENCODING) {
        headers.remove(header::CONTENT_LENGTH);
    }
    let host = headers.get(header::HOST).cloned();
    strip_hop_by_hop(&mut headers);
    if let Some(host) = host {
        headers.insert(header::HOST, host);
    }
    forwarded::set_client_headers(&mut headers, peer.ip(), gateway.trust_proxy);
    if websocket {
        set_upgrade(&mut headers);
    }

    let mut outgoing = gateway.client.request(parts.method, url).headers(headers);
    if !body.is_end_stream() {
        outgoing = outgoing.body(reqwest::Body::wrap_stream(body.into_data_stream()));
    }
    let response = match outgoing.send().await {
        Ok(response) => response,
        Err(error) => {
            // Without the URL: its query string can carry tokens.
            tracing::error!(error = %error.without_url(), "upstream request failed");
            return StatusCode::BAD_GATEWAY.into_response();
        }
    };

    if response.status() == StatusCode::SWITCHING_PROTOCOLS {
        return match client_upgrade {
            Some(client_upgrade) if websocket => tunnel(client_upgrade, response),
            _ => StatusCode::BAD_GATEWAY.into_response(),
        };
    }
    let (mut parts, body) = axum::http::Response::from(response).into_parts();
    strip_hop_by_hop(&mut parts.headers);
    Response::from_parts(parts, Body::new(body))
}

/// Answers the client's upgrade with the upstream's and joins the two connections.
fn tunnel(client: OnUpgrade, upstream: reqwest::Response) -> Response {
    let mut headers = upstream.headers().clone();
    strip_hop_by_hop(&mut headers);
    set_upgrade(&mut headers);

    tokio::spawn(async move {
        let (client, mut upstream) = match (client.await, upstream.upgrade().await) {
            (Ok(client), Ok(upstream)) => (client, upstream),
            (client, upstream) => {
                tracing::warn!(
                    client = client.is_ok(),
                    upstream = upstream.is_ok(),
                    "upgrade failed"
                );
                return;
            }
        };
        // Ends when either side closes; a reset is an ordinary way for that to happen.
        if let Err(error) =
            tokio::io::copy_bidirectional(&mut TokioIo::new(client), &mut upstream).await
        {
            tracing::debug!(%error, "tunnel closed");
        }
    });
    (StatusCode::SWITCHING_PROTOCOLS, headers).into_response()
}

fn set_upgrade(headers: &mut HeaderMap) {
    headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
}

/// Removes the connection's own headers, including the ones `Connection` names.
fn strip_hop_by_hop(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| name.trim().parse().ok())
        .collect();
    for name in named {
        headers.remove(name);
    }
    for name in HOP_BY_HOP {
        headers.remove(name);
    }
}
