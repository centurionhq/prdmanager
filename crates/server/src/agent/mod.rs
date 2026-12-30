//! The chat of the document agent (SDD-009, SDD-183; `api/documents-agent.ts` in Node), over the loop
//! of `prdm-agent`: messages as server-sent events and «Detener»; and the start and the fork of a
//! Construir conversation. Off unless `PRDM_GATEWAY_AGENT=1`. What writes the collaborative document
//! (accepting a proposal, the turns of Construir) stays in Node.

mod construir;
mod conversations;
pub(crate) mod document;
mod prompt;
mod relay;
mod routes;
pub(crate) mod schema;
mod store;
mod tools;
mod uploads;

pub(crate) use document::sections;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{routing::post, Extension, Router};
use prdm_agent::{deepseek, Turns};

use crate::api::SecurityHeaders;
use crate::{auth::Windows, quotas::Limits, state, state::AppState};

/// What the chat reads from the environment, with the names of Node. It holds the provider's key.
pub(crate) struct Settings {
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
    limits: Limits,
    reservation_tokens: i64,
    requests_per_minute: u32,
    /// `PRDM_AGENT_DOCUMENT_REVIEW=1`: a second reader after what Construir writes.
    document_review: bool,
    /// `PRDM_RUST_DESIGN_TURNS=1`: Construir turns about designs are answered here too. Off by default:
    /// the tools of design systems, export, import and data sources are still only Node's.
    design_turns: bool,
    /// One turn per person in this process, whichever chat asks.
    turns: Turns,
}

impl Settings {
    /// Whether a chat turn is running here.
    pub(crate) fn busy(&self) -> bool {
        self.turns.busy()
    }
}

/// A positive integer of `name`, or its default when unset.
fn positive<T: std::str::FromStr + Default + PartialOrd>(
    var: &impl Fn(&str) -> Option<String>,
    name: &str,
    default: T,
) -> Result<T, String> {
    var(name).map_or(Ok(default), |value| {
        value
            .parse::<T>()
            .ok()
            .filter(|value| *value > T::default())
            .ok_or_else(|| format!("{name} must be a positive integer"))
    })
}

impl Settings {
    /// `None` unless `PRDM_GATEWAY_AGENT=1`.
    ///
    /// # Errors
    /// Names the variable that does not hold, never its value.
    pub(crate) fn from_vars(
        var: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Arc<Self>>, String> {
        match var("PRDM_GATEWAY_AGENT").as_deref() {
            None | Some("0") => return Ok(None),
            Some("1") => {}
            Some(_) => return Err("PRDM_GATEWAY_AGENT must be 0 or 1".into()),
        }
        let api_key =
            var("DEEPSEEK_API_KEY").ok_or("PRDM_GATEWAY_AGENT=1 needs DEEPSEEK_API_KEY")?;
        let defaults = Limits::default();
        let limits = Limits {
            daily_per_org: positive(
                &var,
                "PRDM_AGENT_DAILY_TOKENS_PER_ORG",
                defaults.daily_per_org,
            )?,
            daily_global: positive(
                &var,
                "PRDM_AGENT_DAILY_TOKENS_GLOBAL",
                defaults.daily_global,
            )?,
            ..defaults
        };
        Ok(Some(Arc::new(Self {
            api_key,
            base_url: var("DEEPSEEK_BASE_URL"),
            model: var("DEEPSEEK_MODEL"),
            limits,
            reservation_tokens: positive(&var, "PRDM_AGENT_CHAT_RESERVATION_TOKENS", 160_000)?,
            requests_per_minute: positive(&var, "PRDM_AGENT_RPM_PER_USER", 10)?,
            document_review: var("PRDM_AGENT_DOCUMENT_REVIEW").as_deref() == Some("1"),
            design_turns: var("PRDM_RUST_DESIGN_TURNS").as_deref() == Some("1"),
            turns: Turns::default(),
        })))
    }
}

/// What every request of the chat shares.
struct Shared {
    llm: deepseek::DeepSeek,
    settings: Arc<Settings>,
    rate: Mutex<Windows<String>>,
    remembered: construir::Remembered,
}

const RATE_WINDOW: Duration = Duration::from_secs(60);
/// How long a shutdown waits for the turns to end, and then for the ones it cut to be saved.
const DRAIN_GRACE: Duration = Duration::from_secs(45);
const DRAIN_SAVE: Duration = Duration::from_secs(10);

/// Takes no new turns and waits for those running; `now` cuts them without waiting. A turn that is cut is
/// saved as `interrupted` and gives back what it did not spend of its reservation.
pub(crate) async fn drain(settings: &Settings, now: bool) {
    let turns = &settings.turns;
    let running = turns.busy();
    let grace = if now { Duration::ZERO } else { DRAIN_GRACE };
    turns.drain(grace, DRAIN_SAVE).await;
    if running {
        // For the end of their streams to reach the browser before the process exits.
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

/// The agent's routes, and apart the relay of Construir's turns to `upstream`, which goes after the
/// gateway's layers: what Node answers comes back as it sent it.
pub(crate) fn router(
    settings: &state::Settings,
    upstream: axum::Router,
    headers: SecurityHeaders,
) -> (Router<AppState>, Router<AppState>) {
    let off = || (Router::new(), Router::new());
    let exports_renderer = settings.exports.renderer;
    let live_routes = settings.live_routes;
    let Some(settings) = settings.agent.clone() else {
        return off();
    };
    let mut config = deepseek::Config::new(settings.api_key.clone());
    if let Some(url) = &settings.base_url {
        config.base_url.clone_from(url);
    }
    if let Some(model) = &settings.model {
        config.model.clone_from(model);
    }
    let llm = match deepseek::DeepSeek::new(config) {
        Ok(llm) => llm,
        Err(error) => {
            tracing::error!(%error, "the agent chat is left to Node");
            return off();
        }
    };
    let renderer = crate::exports::renderer(exports_renderer);
    let shared = Arc::new(Shared {
        llm,
        settings,
        rate: Mutex::default(),
        remembered: construir::Remembered::default(),
    });
    let agent =
        "/api/app/organizations/{org_slug}/projects/{project_slug}/documents/{doc_id}/agent";
    let construir_base =
        "/api/app/organizations/{org_slug}/projects/{project_slug}/construir/conversations";
    // Construir reads and writes the live document, so it needs Rust to own the collaboration.
    // Construir reads and writes the live document, so it is answered here only when Rust owns the
    // collaboration; without it its turns are relayed to Node.
    let turn = format!("{construir_base}/{{conversation_id}}");
    let (construir, relayed) = if live_routes {
        let upstream = relay::Upstream(upstream);
        let relayed = construir::turns(shared.clone(), upstream, headers, &turn);
        (construir::router(shared.clone()), relayed)
    } else {
        let relayed = Router::new()
            .route(&format!("{turn}/messages"), post(relay::construir_turn))
            .layer(Extension(relay::Upstream(upstream)))
            .layer(Extension(headers))
            .layer(Extension(shared.clone()));
        (Router::new(), relayed)
    };
    let routes = Router::new()
        .route(construir_base, post(conversations::create))
        .route(
            &format!("{construir_base}/{{conversation_id}}/fork"),
            post(conversations::fork),
        )
        .route(&format!("{agent}/messages"), post(routes::message))
        .route(&format!("{agent}/stop"), post(routes::stop))
        .layer(Extension(shared))
        .merge(uploads::router(renderer))
        .merge(construir);
    (routes, relayed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_off_unless_asked_for_and_then_needs_the_key() {
        let from = |flag: Option<&str>, key: Option<&str>| {
            Settings::from_vars(|name| match name {
                "PRDM_GATEWAY_AGENT" => flag.map(str::to_owned),
                "DEEPSEEK_API_KEY" => key.map(str::to_owned),
                _ => None,
            })
        };
        assert!(from(None, Some("k")).unwrap().is_none());
        assert!(from(Some("0"), Some("k")).unwrap().is_none());
        assert!(from(Some("1"), Some("k")).unwrap().is_some());
        assert!(from(Some("1"), None).is_err());
        assert!(from(Some("yes"), Some("k")).is_err());
    }
}
