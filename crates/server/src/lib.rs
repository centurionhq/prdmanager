//! The always-on Rust front of the prdm server (SDD-175 phase 1).

// The `Send` proof of a spawned turn goes through every query of its tools.
#![recursion_limit = "256"]

mod accounts;
mod agent;
mod api;
pub mod auth;
mod cli;
pub mod collab;
pub mod config;
mod construir;
pub mod derived;
pub mod design;
pub mod designgen;
mod designs;
mod documents;
pub mod egress;
pub mod engine;
pub mod error;
pub mod exports;
mod files;
mod forwarded;
mod graph_reads;
mod history;
pub mod jobs;
mod left_to_node;
mod livedoc;
pub mod mcp;
pub mod ops;
mod orgs;
pub mod pagination;
pub mod permissions;
pub mod preview;
mod proxy;
mod public_site;
pub mod query;
pub mod quotas;
pub mod rules;
mod server;
pub mod state;
pub mod store;
pub mod sync;
pub mod writes;

use std::borrow::Cow;

use axum::{extract::Request, routing::get, Json, Router};
pub use cli::bootstrap_superadmin_command;
use config::Config;
pub use server::{serve, HEADER_READ_TIMEOUT};
use tower_http::trace::TraceLayer;

/// The path as it may be logged. Some carry a secret, like the token of a reset link: those are cut,
/// as Node cuts them (`logging.ts`).
fn loggable(path: &str) -> Cow<'_, str> {
    let decoded = percent_encoding::percent_decode_str(path)
        .decode_utf8_lossy()
        .to_ascii_lowercase();
    if decoded.contains("reset-password/") {
        return "[reset link]".into();
    }
    for prefix in ["/invite/", "/d/"] {
        if decoded.starts_with(prefix) {
            return format!("{prefix}[redacted]").into();
        }
    }
    path.into()
}

/// Liveness of the gateway itself. Under its own prefix so it never hides a route of the Node server.
pub const HEALTH_PATH: &str = "/_gateway/health";

/// What the server does once before it listens, with the routes of accounts on: a platform admin
/// left as member of an organization is removed, as Node does at startup. A failure is logged and
/// does not keep the server from starting.
pub async fn startup(config: &Config) {
    if let Some(settings) = &config.api {
        exports::start(settings).await;
        designgen::start(settings).await;
    }
    let Some(settings) = config
        .api
        .as_ref()
        .filter(|settings| settings.auth.is_some())
    else {
        return;
    };
    let state = state::AppState::new(settings, config.trust_proxy);
    match accounts::reconcile_superadmin_memberships(state.pool()).await {
        Ok(0) => {}
        Ok(removed) => {
            tracing::warn!(removed, "removed stray superadmin organization memberships");
        }
        Err(error) => tracing::error!(message = error.message(), "startup cleanup failed"),
    }
}

/// Ends the agent's turns before the process does: no new ones, and those running are waited for, or cut
/// right away with `now`. Without the agent here there is nothing to wait for.
pub async fn drain_turns(config: &Config, now: bool) {
    if let Some(settings) = config.api.as_ref().and_then(|api| api.agent.as_ref()) {
        agent::drain(settings, now).await;
    }
}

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
                let path = loggable(request.uri().path());
                tracing::info_span!("request", method = %request.method(), path = %path)
            }),
        )
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_secret_in_the_path_is_not_logged() {
        for path in [
            "/api/auth/reset-password/s3cret",
            "//api/auth/reset%2Dpassword/s3cret",
            "/reset-password/s3cret",
            "/invite/s3cret",
            "/d/s3cret/index.html",
        ] {
            assert!(!super::loggable(path).contains("s3cret"), "{path}");
        }
        assert_eq!(super::loggable("/api/app/projects"), "/api/app/projects");
    }
}
