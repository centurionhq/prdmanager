//! `GET /api/health`. Node still does most of the work, so the gateway is only healthy if Node says
//! it is: the deploy checks ask this path.

use std::time::Duration;

use axum::{
    extract::{Request, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use serde_json::json;
use tower::ServiceExt;

pub(super) const PATH: &str = "/api/health";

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
