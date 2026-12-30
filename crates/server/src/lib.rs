//! The always-on Rust front of the prdm server (SDD-175 phase 1).

pub mod config;

use axum::{extract::Request, routing::get, Json, Router};
use tower_http::trace::TraceLayer;

/// Liveness of the gateway itself. Under its own prefix so it never hides a route of the Node server.
pub const HEALTH_PATH: &str = "/_gateway/health";

/// The gateway's router.
pub fn app() -> Router {
    Router::new()
        .route(
            HEALTH_PATH,
            get(|| async { Json(std::collections::BTreeMap::from([("status", "ok")])) }),
        )
        .layer(
            // The query string stays out of the logs: it can carry tokens.
            TraceLayer::new_for_http().make_span_with(|request: &Request| {
                tracing::info_span!("request", method = %request.method(), path = request.uri().path())
            }),
        )
}
