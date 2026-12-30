//! The always-on Rust front of the prdm server (SDD-175 phase 1).

mod api;
pub mod auth;
pub mod config;
mod construir;
pub mod derived;
mod designs;
mod documents;
pub mod engine;
pub mod error;
mod files;
mod forwarded;
mod graph_reads;
mod history;
pub mod mcp;
mod orgs;
pub mod pagination;
pub mod permissions;
mod proxy;
mod public_site;
pub mod query;
pub mod rules;
mod server;
pub mod state;
pub mod store;
pub mod sync;
pub mod writes;

use axum::{extract::Request, routing::get, Json, Router};
use config::Config;
pub use server::{serve, HEADER_READ_TIMEOUT};
use tower_http::trace::TraceLayer;

/// Liveness of the gateway itself. Under its own prefix so it never hides a route of the Node server.
pub const HEALTH_PATH: &str = "/_gateway/health";

/// The gateway's router: its own health, the reads it serves itself, and everything else to the Node
/// server. Run it with [`serve`], or give it the
/// peer's address some other way: the proxy needs it.
///
/// # Panics
/// If the HTTP client cannot be built.
pub fn app(config: &Config) -> Router {
    let proxy = proxy::router(config);
    let mut router = Router::new();
    if let Some(settings) = &config.api {
        router = router.merge(api::router(settings, config.trust_proxy, proxy.clone()));
    }
    // What no route above takes: to Node, unless the flag says some of it is served here.
    let rest = match (&config.site, &config.api) {
        (Some(site), Some(api)) => public_site::router(site, api, config.trust_proxy, proxy),
        _ => proxy,
    };
    router
        .route(
            HEALTH_PATH,
            get(|| async { Json(std::collections::BTreeMap::from([("status", "ok")])) }),
        )
        .fallback_service(rest)
        .layer(
            // The query string stays out of the logs: it can carry tokens.
            TraceLayer::new_for_http().make_span_with(|request: &Request| {
                tracing::info_span!("request", method = %request.method(), path = request.uri().path())
            }),
        )
}
