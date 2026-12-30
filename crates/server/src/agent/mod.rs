//! The chat of the document agent (SDD-009, SDD-183; `api/documents-agent.ts` in Node), over the loop
//! of `prdm-agent`: messages as server-sent events and «Detener». Off unless `PRDM_GATEWAY_AGENT=1`.
//! Accepting or rejecting a proposal writes the collaborative document and stays in Node.

mod document;
mod prompt;
mod routes;
mod schema;
mod store;
mod tools;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{routing::post, Extension, Router};
use prdm_agent::{deepseek, Turns};

use crate::{auth::Windows, quotas::Limits, state, state::AppState};

/// What the chat reads from the environment, with the names of Node. It holds the provider's key.
pub(crate) struct Settings {
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
    limits: Limits,
    reservation_tokens: i64,
    requests_per_minute: u32,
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
        })))
    }
}

/// What every request of the chat shares.
struct Shared {
    llm: deepseek::DeepSeek,
    settings: Arc<Settings>,
    /// One turn per person, in this process.
    turns: Turns,
    rate: Mutex<Windows<String>>,
}

const RATE_WINDOW: Duration = Duration::from_secs(60);

pub(crate) fn router(settings: &state::Settings) -> Router<AppState> {
    let Some(settings) = settings.agent.clone() else {
        return Router::new();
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
            return Router::new();
        }
    };
    let shared = Arc::new(Shared {
        llm,
        settings,
        turns: Turns::default(),
        rate: Mutex::default(),
    });
    let agent =
        "/api/app/organizations/{org_slug}/projects/{project_slug}/documents/{doc_id}/agent";
    Router::new()
        .route(&format!("{agent}/messages"), post(routes::message))
        .route(&format!("{agent}/stop"), post(routes::stop))
        .layer(Extension(shared))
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
