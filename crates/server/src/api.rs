//! The routes served here, and what Node puts on every response: security headers
//! (`packages/server/src/security-headers.ts`) and compression (`@fastify/compress`).

use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue},
    middleware,
    response::{IntoResponse, Response},
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use tower::ServiceExt;
use tower_http::{
    catch_panic::CatchPanicLayer,
    compression::{
        predicate::{Predicate, SizeAbove},
        CompressionLayer, CompressionLevel,
    },
};

use crate::{
    accounts, agent, auth, construir, derived, designs, documents,
    error::ApiError,
    exports, files, graph_reads, history, left_to_node, livedoc, mcp, orgs,
    state::{AppState, Settings},
    sync, writes,
};

/// Every module's routes. A method a route does not serve goes to `proxy`, like every other path.
pub(crate) fn router(settings: &Settings, trust_proxy: bool, proxy: Router) -> Router {
    let headers = SecurityHeaders::new(settings);
    let state = AppState::new(settings, trust_proxy);
    // Off by default; without it these paths are forwarded with everything else.
    let auth = auth::routes::router(settings, state.pool().clone(), trust_proxy).map_or_default(
        |routes| {
            routes
                .route_layer(CatchPanicLayer::custom(|_| {
                    ApiError::internal("a handler panicked").into_response()
                }))
                .route_layer(compression())
                .route_layer(middleware::map_response_with_state(
                    headers.clone(),
                    finish_auth,
                ))
        },
    );
    let design = if settings.design {
        crate::design::routes::router(proxy.clone(), settings.design_jobs_per_day)
    } else {
        Router::new()
    };
    let (agent_routes, agent_relay) = agent::router(settings, proxy.clone(), headers.clone());
    Router::new()
        .merge(files::router())
        .merge(graph_reads::router())
        .merge(documents::router())
        .merge(history::router())
        .merge(designs::router())
        .merge(design)
        .merge(orgs::router())
        .merge(construir::router())
        .merge(agent_routes)
        .merge(writes::router(proxy.clone(), settings.routes))
        .merge(left_to_node::router(settings))
        .merge(sync::router(settings, trust_proxy, proxy.clone()))
        .merge(derived::router())
        .merge(livedoc::router(settings))
        // Behind `PRDM_GATEWAY_EXPORTS` (WO-1362).
        .merge(exports::router(settings))
        .merge(accounts::router(settings, &state))
        .route_layer(CatchPanicLayer::custom(|_| {
            ApiError::internal("a handler panicked").into_response()
        }))
        .route_layer(compression())
        .route_layer(middleware::map_response_with_state(headers.clone(), finish))
        // After the layers: what MCP forwards must come back as Node sent it. It finishes its own answers.
        .merge(agent_relay)
        .merge(mcp::router(
            proxy.clone(),
            headers,
            settings.routes,
            settings.design,
        ))
        // With its own layers: better-auth names no charset.
        .merge(auth)
        // After the layers, so that proxied answers keep the headers of Node.
        .method_not_allowed_fallback(move |request: Request| proxy.clone().oneshot(request))
        .with_state(state)
}

/// As @fastify/compress: from 1024 bytes, and only what is worth it.
fn compression() -> CompressionLayer<impl Predicate> {
    CompressionLayer::new()
        // Brotli's default, 11, takes seconds and tens of MB on a large graph.
        .quality(CompressionLevel::Precise(4))
        .compress_when(SizeAbove::new(1024).and(compressible))
}

/// [`finish`], leaving the `content-type` of better-auth as it is.
async fn finish_auth(policy: State<SecurityHeaders>, response: Response) -> Response {
    let kind = response.headers().get(header::CONTENT_TYPE).cloned();
    let mut response = finish(policy, response).await;
    if let Some(kind) = kind {
        response.headers_mut().insert(header::CONTENT_TYPE, kind);
    }
    response
}

pub(crate) fn compressible(
    _: axum::http::StatusCode,
    _: axum::http::Version,
    headers: &HeaderMap,
    _: &axum::http::Extensions,
) -> bool {
    let Some(kind) = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let kind = kind.split(';').next().unwrap_or_default().trim();
    kind != "text/event-stream"
        && (kind.starts_with("text/")
            || kind.ends_with("json")
            || kind.ends_with("xml")
            || matches!(
                kind,
                "application/javascript" | "application/octet-stream" | "application/wasm"
            ))
}

/// The policy of Node is this, with a new style nonce between the two halves on every response.
#[derive(Clone)]
pub(crate) struct SecurityHeaders {
    before_nonce: String,
    after_nonce: String,
    production: bool,
}

impl SecurityHeaders {
    pub(crate) fn new(settings: &Settings) -> Self {
        let public = &settings.public_url;
        let scheme = if public.scheme() == "https" {
            "wss"
        } else {
            "ws"
        };
        let host = public.host_str().unwrap_or_default();
        let port = public
            .port()
            .map_or_else(String::new, |port| format!(":{port}"));
        let preview = settings
            .preview_origin
            .as_ref()
            .map_or_else(String::new, |origin| format!("; frame-src {origin}"));
        Self {
            before_nonce: "default-src 'self'; script-src 'self'; style-src 'self' 'nonce-".into(),
            after_nonce: format!(
                "'; img-src 'self' data:; connect-src 'self' {scheme}://{host}{port}; \
                 font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'{preview}"
            ),
            production: settings.node_env.as_deref() == Some("production"),
        }
    }
}

impl SecurityHeaders {
    /// A new style nonce and the policy that allows it: what is served with a nonce in it names both.
    pub(crate) fn fresh(&self) -> Result<(String, HeaderValue), ApiError> {
        let mut nonce = [0_u8; 16];
        getrandom::fill(&mut nonce).map_err(ApiError::internal)?;
        let nonce = STANDARD.encode(nonce);
        let csp = format!("{}{nonce}{}", self.before_nonce, self.after_nonce);
        let csp = HeaderValue::from_str(&csp).map_err(ApiError::internal)?;
        Ok((nonce, csp))
    }
}

pub(crate) async fn finish(
    State(policy): State<SecurityHeaders>,
    mut response: Response,
) -> Response {
    let csp = match policy.fresh() {
        Ok((_, csp)) => csp,
        Err(error) => return error.into_response(),
    };
    let headers = response.headers_mut();
    // A handler that names its own policy keeps it: downloads are sandboxed.
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(csp);
    let mut set = |name: HeaderName, value| headers.insert(name, HeaderValue::from_static(value));
    set(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    set(header::REFERRER_POLICY, "no-referrer");
    if policy.production {
        set(
            header::STRICT_TRANSPORT_SECURITY,
            "max-age=63072000; includeSubDomains; preload",
        );
    }
    // Fastify names the charset, axum's `Json` does not. A download keeps its stored type.
    if !headers.contains_key(header::CONTENT_DISPOSITION)
        && headers
            .get(header::CONTENT_TYPE)
            .is_some_and(|value| value == "application/json")
    {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );
    }
    response
}

#[cfg(test)]
mod tests {
    use super::{router, Router, Settings};

    fn settings(flags: &[&str]) -> Settings {
        Settings::from_vars(|name| {
            let value = match name {
                "DATABASE_URL" => "postgres://prdm_app:unused@127.0.0.1:1/unused",
                "BETTER_AUTH_SECRET" | "PRDM_COLLAB_INTERNAL_SECRET" => {
                    "0123456789abcdef0123456789abcdef"
                }
                "PRDM_PUBLIC_URL" | "PRDM_GATEWAY_COLLAB_INTERNAL_URL" => "http://127.0.0.1:1",
                "FALKORDB_PASSWORD" | "DEEPSEEK_API_KEY" => "unused",
                "SMTP_HOST" => "127.0.0.1",
                "SMTP_PORT" => "1",
                "EMAIL_FROM" | "SMTP_FROM" => "a@example.test",
                flag if flags.contains(&flag) => "1",
                _ => return None,
            };
            Some(value.to_owned())
        })
        .unwrap()
        .unwrap()
    }

    /// Axum panics on two modules that serve one method of one path.
    #[tokio::test]
    async fn every_switch_of_the_gateway_builds_together() {
        let all = [
            "PRDM_GATEWAY_AGENT",
            "PRDM_GATEWAY_AUTH",
            "PRDM_GATEWAY_DESIGN",
            "PRDM_GATEWAY_EXPORTS",
            "PRDM_GATEWAY_LIVEDOC",
            "PRDM_GATEWAY_ROUTES",
        ];
        let _ = router(&settings(&all), false, Router::new());
    }

    #[tokio::test]
    async fn what_was_added_is_off_unless_asked_for() {
        let off = settings(&[]);
        assert!(!off.design && !off.routes && !off.live_routes);
        assert!(off.agent.is_none() && off.auth.is_none());
    }

    #[test]
    fn a_preview_on_the_origin_of_the_app_is_refused() {
        let refused = Settings::from_vars(|name| {
            Some(match name {
                "DATABASE_URL" => "postgres://prdm_app:unused@127.0.0.1:1/unused".to_owned(),
                "BETTER_AUTH_SECRET" => "0123456789abcdef0123456789abcdef".to_owned(),
                "PRDM_PUBLIC_URL" | "PRDM_PREVIEW_URL" => "http://127.0.0.1:1".to_owned(),
                "FALKORDB_PASSWORD" => "unused".to_owned(),
                _ => return None,
            })
        });
        assert!(refused.is_err());
    }
}
