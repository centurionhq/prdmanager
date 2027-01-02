//! What the design routes read from the environment, and what they count per process. It holds
//! credentials: it has no `Debug`.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use crate::error::ApiError;

/// How much of one kind of slow work a key has open at once, per process.
#[derive(Clone, Default)]
pub(super) struct Slots(Arc<Mutex<HashMap<String, usize>>>);

/// A place taken; dropping it frees it.
pub(super) struct Slot {
    slots: Slots,
    key: String,
}

impl Slots {
    /// # Errors
    /// 429 with `message` when `key` already holds `max`.
    pub fn take(&self, key: &str, max: usize, message: &'static str) -> Result<Slot, ApiError> {
        let mut open = self.0.lock().map_err(ApiError::internal)?;
        let held = open.entry(key.to_owned()).or_default();
        if *held >= max {
            return Err(ApiError::rate_limited_because(message));
        }
        *held += 1;
        Ok(Slot {
            slots: self.clone(),
            key: key.to_owned(),
        })
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut open) = self.slots.0.lock() {
            if let Some(held) = open.get_mut(&self.key) {
                *held -= 1;
                if *held == 0 {
                    open.remove(&self.key);
                }
            }
        }
    }
}

#[derive(Clone)]
pub(crate) struct Env {
    /// `PRDM_DESIGN_JOBS_PER_DAY`.
    pub(super) jobs_per_day: i64,
    /// `PRDM_DESIGN_SCREEN_TOKENS`: what a new screen may spend of the day's design quota.
    pub(super) screen_tokens: i64,
    /// Whether there is a `DEEPSEEK_API_KEY`: without it no design is generated.
    pub(super) model: bool,
    pub(super) chat_tokens: i64,
    pub(super) design_tokens: i64,
    /// `PRDM_IMPORT_ALLOWED_HOSTS`.
    pub(super) import_hosts: Vec<String>,
    pub(super) github_token: Option<String>,
    pub(super) figma_token: Option<String>,
    /// The organizations whose imports may use those tokens.
    pub(super) credential_orgs: Vec<String>,
    /// `PRDM_CONNECTOR_ALLOWED_HOSTS`.
    pub(super) connector_hosts: Vec<String>,
    /// `PRDM_CONNECTOR_KEY`.
    pub(super) connector_key: Option<[u8; 32]>,
    /// The streams each person follows.
    pub(super) streams: Slots,
    /// The imports each organization has open.
    pub(super) imports: Slots,
}

impl Env {
    /// `PRDM_DESIGN_JOBS_PER_DAY`.
    pub(crate) fn jobs_per_day(&self) -> i64 {
        self.jobs_per_day
    }

    /// How many new screens the day still allows, by the jobs already created and the tokens spent.
    pub(crate) fn screens_left(&self, created: i64, design_tokens: i64) -> i64 {
        let jobs = self.jobs_per_day - created;
        let tokens = (self.design_tokens - design_tokens) / self.screen_tokens;
        jobs.min(tokens).max(0)
    }

    /// # Errors
    /// The name of the variable that is set to an invalid value, never the value.
    pub(crate) fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let var = |name: &str| var(name).filter(|value| !value.is_empty());
        let positive = |name: &str, default: i64| {
            var(name)
                .map_or(Ok(default), |value| value.parse::<i64>())
                .ok()
                .filter(|number| *number > 0)
                .ok_or_else(|| format!("{name} must be a positive integer"))
        };
        let list = |name: &str| {
            var(name)
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|entry| !entry.is_empty())
                .map(str::to_owned)
                .collect()
        };
        let connector_key = var("PRDM_CONNECTOR_KEY")
            .map(|hex| key(&hex).ok_or("PRDM_CONNECTOR_KEY must be 32 bytes in hexadecimal"))
            .transpose()?;
        Ok(Self {
            jobs_per_day: positive("PRDM_DESIGN_JOBS_PER_DAY", 20)?,
            screen_tokens: positive("PRDM_DESIGN_SCREEN_TOKENS", 400_000)?,
            model: var("DEEPSEEK_API_KEY").is_some(),
            chat_tokens: positive("PRDM_AGENT_DAILY_TOKENS_PER_ORG", 600_000)?,
            design_tokens: positive("PRDM_AGENT_DAILY_DESIGN_TOKENS_PER_ORG", 1_000_000)?,
            import_hosts: list("PRDM_IMPORT_ALLOWED_HOSTS"),
            github_token: var("PRDM_IMPORT_GITHUB_TOKEN"),
            figma_token: var("PRDM_IMPORT_FIGMA_TOKEN"),
            credential_orgs: list("PRDM_IMPORT_CREDENTIAL_ORGS"),
            connector_hosts: list("PRDM_CONNECTOR_ALLOWED_HOSTS"),
            connector_key,
            streams: Slots::default(),
            imports: Slots::default(),
        })
    }
}

fn key(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let mut key = [0; 32];
    for (at, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[at * 2..at * 2 + 2], 16).ok()?;
    }
    Some(key)
}
