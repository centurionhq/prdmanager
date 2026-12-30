//! `GET /api/health`: the deploy checks ask this path. While Node does part of the work, the gateway
//! is only healthy if Node says it is. With `PRDM_GATEWAY_HEALTH=1` the gateway answers for itself,
//! `/api/health/turns` included.

use std::{sync::Arc, time::Duration};

use axum::{
    extract::{Request, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde_json::json;
use tower::ServiceExt;

pub(super) const PATH: &str = "/api/health";
pub(super) const TURNS_PATH: &str = "/api/health/turns";

/// Both paths as Node answers them, from this process: `turns` says whether a chat turn is running,
/// for whoever is about to restart it.
pub(super) fn own(agent: Option<Arc<crate::agent::Settings>>) -> Router {
    Router::new()
        .route(PATH, get(|| async { Json(json!({ "status": "ok" })) }))
        .route(
            TURNS_PATH,
            get(move || async move {
                Json(json!({ "busy": agent.is_some_and(|agent| agent.busy()) }))
            }),
        )
}

const NODE_TIMEOUT: Duration = Duration::from_secs(5);

/// The body Node gives, once Node has said it is up; 503 otherwise.
pub(super) async fn health(State(node): State<Router>, request: Request) -> Response {
    let mut ask = Request::new(axum::body::Body::empty());
    *ask.method_mut() = Method::GET;
    *ask.uri_mut() = axum::http::Uri::from_static(PATH);
    // The proxy needs the address of the peer.
    ask.extensions_mut().clone_from(request.extensions());
    let up = match tokio::time::timeout(NODE_TIMEOUT, node.oneshot(ask)).await {
        Ok(Ok(response)) => response.status() == StatusCode::OK,
        _ => false,
    };
    if up {
        Json(json!({ "status": "ok" })).into_response()
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "unavailable" })),
        )
            .into_response()
    }
}
