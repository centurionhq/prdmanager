//! What anyone may ask without a session (WO-1365): the built SPA, `/api/health` and the read-only
//! plugin repository. Behind `PRDM_GATEWAY_STATIC=1`; without it all of it is forwarded to Node.

mod health;
mod plugin_git;
mod plugin_repo;
mod spa;

use std::{path::PathBuf, sync::Arc};

use axum::{
    extract::{Request, State},
    http::Method,
    middleware,
    response::Response,
    routing::get,
    Router,
};
use tower::ServiceExt;
use tower_http::compression::{
    predicate::{Predicate, SizeAbove},
    CompressionLayer, CompressionLevel,
};

use crate::{
    api::{compressible, finish, SecurityHeaders},
    state,
};

/// Relative to the working directory, which is the root of the checkout (see the unit in `deploy/`).
const APP_DIST: &str = "packages/app/dist";
const PLUGINS_DIR: &str = "plugins";

/// Where the files served here come from.
#[derive(Debug, Clone)]
pub struct Settings {
    app_dist: PathBuf,
    plugins_dir: PathBuf,
    /// The port of `PRDM_GATEWAY_LISTEN`, which names the directory the plugin repository is built in.
    port: u16,
    /// `PRDM_GATEWAY_HEALTH=1`: `/api/health` no longer asks Node.
    own_health: bool,
}

impl Settings {
    /// `None` unless `PRDM_GATEWAY_STATIC` is `1`. `PRDM_GATEWAY_APP_DIST` and
    /// `PRDM_GATEWAY_PLUGINS_DIR` move the two directories.
    ///
    /// # Errors
    /// Returns a message if the flag is neither `0` nor `1`, or if the SPA is not built.
    pub(crate) fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Option<Self>, String> {
        match var("PRDM_GATEWAY_STATIC").as_deref() {
            None | Some("0") => return Ok(None),
            Some("1") => {}
            Some(other) => {
                return Err(format!("PRDM_GATEWAY_STATIC must be 0 or 1, got {other:?}"))
            }
        }
        let own_health = match var("PRDM_GATEWAY_HEALTH").as_deref() {
            None | Some("0") => false,
            Some("1") => true,
            Some(_) => return Err("PRDM_GATEWAY_HEALTH must be 0 or 1".into()),
        };
        let directory =
            |name: &str, default: &str| PathBuf::from(var(name).unwrap_or_else(|| default.into()));
        let app_dist = directory("PRDM_GATEWAY_APP_DIST", APP_DIST);
        if !app_dist.join("index.html").is_file() {
            return Err(format!(
                "PRDM_GATEWAY_APP_DIST: there is no built app at {}",
                app_dist.display()
            ));
        }
        let port = var("PRDM_GATEWAY_LISTEN")
            .and_then(|listen| listen.rsplit_once(':')?.1.parse().ok())
            .unwrap_or(4611);
        Ok(Some(Self {
            app_dist,
            plugins_dir: directory("PRDM_GATEWAY_PLUGINS_DIR", PLUGINS_DIR),
            port,
            own_health,
        }))
    }
}

#[derive(Clone)]
struct Dispatch {
    site: Router,
    node: Router,
    has_plugins: bool,
    own_health: bool,
}

/// The fallback of the gateway with the flag on: what is served here, and `node` for the rest.
pub(crate) fn router(
    settings: &Settings,
    api: &state::Settings,
    trust_proxy: bool,
    node: Router,
) -> Router {
    let headers = SecurityHeaders::new(api);
    // As Node: the marketplace is an extra, and the server starts without it.
    let repo = plugin_repo::prepare(&settings.plugins_dir, &api.public_url, settings.port)
        .map_err(|error| tracing::error!(%error, "the plugin repository is left to Node"))
        .ok();
    let has_plugins = repo.is_some();
    let health = if settings.own_health {
        health::own(api.agent.clone())
    } else {
        Router::new().route(health::PATH, get(health::health).with_state(node.clone()))
    };
    let mut site = health.fallback_service(spa::router(Arc::new(spa::Spa::new(
        settings.app_dist.clone(),
        headers.clone(),
    ))));
    if let Some(repo) = repo {
        site = site.merge(plugin_git::router(repo, trust_proxy));
    }
    let site = site
        .layer(
            CompressionLayer::new()
                .quality(CompressionLevel::Precise(4))
                .compress_when(SizeAbove::new(1024).and(compressible)),
        )
        .layer(middleware::map_response_with_state(headers, finish));
    Router::new().fallback(dispatch).with_state(Dispatch {
        site,
        node,
        has_plugins,
        own_health: settings.own_health,
    })
}

async fn dispatch(State(state): State<Dispatch>, request: Request) -> Response {
    let path = request.uri().path();
    let health_turns = state.own_health && path == health::TURNS_PATH;
    let target = if (health_turns && *request.method() == Method::GET)
        || serves(request.method(), path, state.has_plugins)
    {
        state.site
    } else {
        state.node
    };
    match target.oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    }
}

/// Whether the request is one of those served here. Whatever Node answers under `/api/`, `/collab`
/// and `/mcp`, its 404 included, stays with Node.
fn serves(method: &Method, path: &str, has_plugins: bool) -> bool {
    let read = matches!(*method, Method::GET | Method::HEAD);
    if read && path == health::PATH {
        return true;
    }
    if has_plugins && plugin_git::serves(method, path) {
        return true;
    }
    let platform = |path: &str| {
        path.starts_with("/api/") || path.starts_with("/collab") || path.starts_with("/mcp")
    };
    read && path.starts_with('/')
        && !platform(path)
        && !spa::decode_uri(path).is_some_and(|decoded| platform(&decoded))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_platform_routes_and_the_writes_stay_with_node() {
        for path in [
            "/api/app/x",
            "/api/health/turns",
            "/collab",
            "/mcp",
            "/%61pi/x",
        ] {
            assert!(!serves(&Method::GET, path, true), "{path}");
        }
        assert!(!serves(&Method::POST, "/", true));
        assert!(!serves(&Method::POST, health::PATH, true));
        assert!(serves(&Method::HEAD, "/o/acme", true));
        assert!(serves(&Method::GET, health::PATH, false));
    }

    #[test]
    fn the_flag_is_off_by_default_and_needs_a_built_app() {
        assert!(Settings::from_vars(|_| None).unwrap().is_none());
        let error = Settings::from_vars(|name| match name {
            "PRDM_GATEWAY_STATIC" => Some("1".into()),
            "PRDM_GATEWAY_APP_DIST" => Some("/nowhere".into()),
            _ => None,
        })
        .unwrap_err();
        assert!(error.contains("PRDM_GATEWAY_APP_DIST"), "{error}");
        let error = Settings::from_vars(|_| Some("yes".into())).unwrap_err();
        assert!(error.contains("PRDM_GATEWAY_STATIC"), "{error}");
    }
}
