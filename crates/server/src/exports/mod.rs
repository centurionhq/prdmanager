//! The exports and previews of designs (WO-1362): the routes, the job lanes `export` and `video`,
//! and the preview listener, over `crates/export`. All of it is off by default:
//!
//! - `PRDM_GATEWAY_EXPORTS=1` or `PRDM_GATEWAY_DESIGN=1`: the export, handoff and preview-link routes
//!   are served here.
//! - `PRDM_RUST_JOB_LANES`: the lanes run here; the Node server reads it too and leaves them alone.
//! - `PRDM_GATEWAY_PREVIEW_LISTEN=ip:port`: the preview origin is served here.
//! - `PRDM_RENDERER=off`: never draws, as in Node.

mod jobs;
mod routes;

use std::{
    collections::BTreeMap,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, OnceLock},
};

use axum::Router;
use prdm_export::{
    render::{Draw, Programs, Renderer},
    Cancel, Design,
};
pub use prdm_export::{Narrow, Offender};

use crate::{
    auth::ProjectAccess,
    error::ApiError,
    jobs::{rust_lanes, Lane, LaneOwner, Runner, RunnerOptions, RUST_LANES_VAR},
    state::{AppState, Settings},
};

/// What a capture takes and gives, as `render/renderer.ts`.
const MAX_CAPTURE_HTML_BYTES: usize = 8_000_000;
const MAX_CAPTURE_BYTES: usize = 8 * 1024 * 1024;

/// What the environment asks of this module.
#[derive(Debug, Clone)]
pub(crate) struct Flags {
    routes: bool,
    lanes: Vec<Lane>,
    preview_listen: Option<SocketAddr>,
    pub(crate) renderer: bool,
}

impl Flags {
    pub(crate) fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let routes = match var("PRDM_GATEWAY_EXPORTS").as_deref() {
            None | Some("0") => false,
            Some("1") => true,
            Some(_) => return Err("PRDM_GATEWAY_EXPORTS must be 0 or 1".into()),
        };
        let mut lanes = rust_lanes(var(RUST_LANES_VAR).as_deref())?;
        lanes.retain(|lane| matches!(lane, Lane::Export | Lane::Video));
        let preview_listen = var("PRDM_GATEWAY_PREVIEW_LISTEN")
            .map(|value| {
                value
                    .parse()
                    .map_err(|_| "PRDM_GATEWAY_PREVIEW_LISTEN must be ip:port")
            })
            .transpose()?;
        Ok(Self {
            routes,
            lanes,
            preview_listen,
            renderer: var("PRDM_RENDERER").as_deref() != Some("off"),
        })
    }
}

/// One renderer for the routes, which say what it can do, and the jobs and captures, which use it.
pub(crate) fn renderer(enabled: bool) -> Arc<Renderer> {
    static RENDERER: OnceLock<Arc<Renderer>> = OnceLock::new();
    if !enabled {
        return Arc::new(Renderer::unavailable());
    }
    RENDERER
        .get_or_init(|| {
            let browsers = std::env::var_os("PLAYWRIGHT_BROWSERS_PATH")
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var_os("HOME")
                        .map(|home| PathBuf::from(home).join(".cache/ms-playwright"))
                })
                .unwrap_or_default();
            // Built beside the gateway by `cargo build --workspace`.
            let driver = std::env::current_exe()
                .ok()
                .map(|exe| exe.with_file_name("prdm-video-driver"));
            Arc::new(Renderer::new(Programs::installed(&browsers, driver)))
        })
        .clone()
}

/// One screen as a picture, for the critique (`render/renderer.ts`): `None` when it could not be
/// drawn in isolation. `html` must be self-contained; no script of it runs.
pub async fn capture(html: String, width: u32, height: u32) -> Option<Vec<u8>> {
    if html.len() > MAX_CAPTURE_HTML_BYTES {
        return None;
    }
    let renderer = renderer(std::env::var("PRDM_RENDERER").as_deref() != Ok("off"));
    let drawn = tokio::task::spawn_blocking(move || {
        renderer.png(&without_scripts(&html), width, height, &Cancel::new())
    })
    .await;
    match drawn {
        Ok(Ok(picture)) if picture.len() <= MAX_CAPTURE_BYTES => Some(picture),
        Ok(Err(error)) => {
            tracing::warn!(reason = error.code(), "a design screen could not be drawn");
            None
        }
        _ => None,
    }
}

/// Whether the screen at `path` fits a 375 px wide phone (PRD-057, WO-1420). The design goes through the
/// same sanitizer and the same isolated renderer as its exports; [`Narrow::NotChecked`] when it cannot be
/// drawn there, which is not the same as fitting. The names of the offenders come from the design.
pub async fn narrow_overflow(
    files: BTreeMap<String, String>,
    images: BTreeMap<String, String>,
    path: String,
) -> Narrow {
    let renderer = renderer(std::env::var("PRDM_RENDERER").as_deref() != Ok("off"));
    narrow_with(renderer, files, images, path).await
}

async fn narrow_with(
    renderer: Arc<Renderer>,
    files: BTreeMap<String, String>,
    images: BTreeMap<String, String>,
    path: String,
) -> Narrow {
    let measured = tokio::task::spawn_blocking(move || {
        let mut design = Design::new("");
        design.files = files;
        design.images = images;
        prdm_export::narrow(renderer.as_ref(), &design, &path, &Cancel::new())
    })
    .await;
    measured.unwrap_or(Narrow::NotChecked)
}

fn without_scripts(html: &str) -> String {
    const DOCTYPE: &str = "<!doctype html>";
    const CSP: &str = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">"#;
    let trimmed = html.trim_start();
    let starts = trimmed
        .get(..DOCTYPE.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(DOCTYPE));
    if starts {
        let (doctype, rest) = trimmed.split_at(DOCTYPE.len());
        format!("{doctype}{CSP}{rest}")
    } else {
        format!("<!DOCTYPE html>{CSP}{html}")
    }
}

/// The routes, empty unless the flag asks for them.
pub(crate) fn router(settings: &Settings) -> Router<AppState> {
    // A design served here has its preview link and its exports served here too.
    if settings.exports.routes || settings.design {
        routes::router(renderer(settings.exports.renderer))
    } else {
        Router::new()
    }
}

/// Starts what runs beside the requests: the lanes this server owns and the preview listener.
/// What cannot be started is logged and left out.
pub(crate) async fn start(settings: &Settings) {
    let flags = &settings.exports;
    if flags.lanes.is_empty() && flags.preview_listen.is_none() {
        return;
    }
    let state = AppState::new(settings, false);
    let pool = state.pool().clone();
    for &lane in &flags.lanes {
        match LaneOwner::acquire(&pool, lane).await {
            Ok(Some(owner)) => {
                let handler = jobs::handler(pool.clone(), renderer(flags.renderer));
                let runner = Runner::new(pool.clone(), owner, handler, RunnerOptions::default());
                // A job cut short goes back to the queue.
                crate::jobs::spawn_background(|stop| runner.run(stop));
            }
            Ok(None) => tracing::warn!(lane = lane.as_str(), "another process runs this lane"),
            Err(error) => tracing::error!(%error, lane = lane.as_str(), "the lane is not run"),
        }
    }
    let Some(address) = flags.preview_listen else {
        return;
    };
    match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => {
            let app = crate::preview::listener(
                state,
                &settings.secret,
                &settings.public_url.origin().ascii_serialization(),
            );
            tokio::spawn(crate::serve(listener, app, crate::HEADER_READ_TIMEOUT));
        }
        Err(error) => tracing::error!(%error, "the preview listener could not start"),
    }
}

/// Why a design cannot be exported as `format` on this server; `None` when it can.
pub(crate) async fn refusal(
    state: &AppState,
    access: &ProjectAccess,
    design: uuid::Uuid,
    format: &str,
) -> Result<Option<String>, ApiError> {
    let renderer = renderer(state.settings().exports.renderer);
    routes::refusal(state, access, renderer, design, format).await
}

/// Queues an export a person confirmed in a conversation: the id of its job.
pub(crate) async fn queue(
    state: &AppState,
    access: &ProjectAccess,
    design: uuid::Uuid,
    request: &serde_json::Value,
) -> Result<String, ApiError> {
    let renderer = renderer(state.settings().exports.renderer);
    routes::queue(state, access, renderer, design, request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_screen_that_cannot_be_drawn_is_not_checked() {
        let files = BTreeMap::from([("index.html".to_owned(), "<p>Hola</p>".to_owned())]);
        let none = Arc::new(Renderer::unavailable());

        let said = narrow_with(none, files, BTreeMap::new(), "index.html".to_owned()).await;

        assert_eq!(said, Narrow::NotChecked);
    }
}
