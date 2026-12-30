//! What `prdm-collab` reads from the environment: the variables of the Node server, by the same names.

use std::{net::SocketAddr, str::FromStr};

use sqlx::postgres::PgConnectOptions;

use super::{limits::Limits, room::DocumentLimits};

/// Where it listens when `PRDM_COLLAB_LISTEN` is unset.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:4612";

/// Where the internal API listens when `PRDM_COLLAB_INTERNAL_LISTEN` is unset.
pub const DEFAULT_INTERNAL_LISTEN: &str = "127.0.0.1:4613";

/// The internal API of [`super::internal`]. It holds a secret: no `Debug`.
pub struct InternalConfig {
    pub listen: SocketAddr,
    pub secret: String,
}

/// It holds secrets: no `Debug`.
pub struct CollabConfig {
    pub listen: SocketAddr,
    pub log_filter: String,
    /// `DATABASE_URL`, with the role `prdm_app`.
    pub database: PgConnectOptions,
    pub secret: String,
    pub public_url: String,
    pub node_env: Option<String>,
    pub trusted_origins: Vec<String>,
    /// `None` without `PRDM_COLLAB_INTERNAL_SECRET`: nothing is served to the Node server.
    pub internal: Option<InternalConfig>,
    pub limits: Limits,
    pub documents: DocumentLimits,
}

impl CollabConfig {
    /// # Errors
    /// Names the variable that is missing or invalid, never its value.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let var = |name: &str| var(name).filter(|value| !value.is_empty());
        let required = |name: &str| var(name).ok_or_else(|| format!("{name} is not set"));
        let number = |name: &str, default: usize| match var(name) {
            None => Ok(default),
            Some(value) => value
                .parse::<usize>()
                .ok()
                .filter(|value| *value > 0)
                .ok_or_else(|| format!("{name} must be a positive integer")),
        };
        let rate = |name: &str, default: u32| {
            number(name, default as usize).map(|value| u32::try_from(value).unwrap_or(u32::MAX))
        };
        let secret = required("BETTER_AUTH_SECRET")?;
        if secret.len() < 32 {
            return Err("BETTER_AUTH_SECRET must be at least 32 bytes".into());
        }
        let internal = match var("PRDM_COLLAB_INTERNAL_SECRET") {
            None => None,
            Some(secret) if secret.len() < 32 => {
                return Err("PRDM_COLLAB_INTERNAL_SECRET must be at least 32 bytes".into())
            }
            Some(secret) => Some(InternalConfig {
                listen: var("PRDM_COLLAB_INTERNAL_LISTEN")
                    .unwrap_or_else(|| DEFAULT_INTERNAL_LISTEN.into())
                    .parse::<SocketAddr>()
                    .ok()
                    .filter(|address| address.ip().is_loopback())
                    .ok_or("PRDM_COLLAB_INTERNAL_LISTEN must be <loopback ip>:<port>")?,
                secret,
            }),
        };
        let defaults = Limits::default();
        let documents = DocumentLimits::default();
        Ok(Self {
            listen: var("PRDM_COLLAB_LISTEN")
                .unwrap_or_else(|| DEFAULT_LISTEN.into())
                .parse()
                .map_err(|_| "PRDM_COLLAB_LISTEN must be ip:port")?,
            log_filter: var("PRDM_COLLAB_LOG").unwrap_or_else(|| "info".into()),
            database: PgConnectOptions::from_str(&required("DATABASE_URL")?)
                .map_err(|_| "DATABASE_URL is not a postgres URL")?,
            secret,
            public_url: required("PRDM_PUBLIC_URL")?,
            node_env: var("NODE_ENV"),
            trusted_origins: var("PRDM_TRUSTED_ORIGINS")
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|origin| !origin.is_empty())
                .map(str::to_owned)
                .collect(),
            internal,
            limits: Limits {
                message_bytes: number("PRDM_COLLAB_MAX_PAYLOAD_BYTES", defaults.message_bytes)?,
                connections_per_user: number(
                    "PRDM_COLLAB_MAX_CONNECTIONS_PER_USER",
                    defaults.connections_per_user,
                )?,
                connections_per_document: number(
                    "PRDM_COLLAB_MAX_CONNECTIONS_PER_DOCUMENT",
                    defaults.connections_per_document,
                )?,
                updates_per_second_per_user: rate(
                    "PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_USER",
                    defaults.updates_per_second_per_user,
                )?,
                updates_per_second_per_document: rate(
                    "PRDM_COLLAB_MAX_UPDATES_PER_SEC_PER_DOCUMENT",
                    defaults.updates_per_second_per_document,
                )?,
                ..defaults
            },
            documents: DocumentLimits {
                rendered_bytes: number("PRDM_COLLAB_MAX_RENDERED_BYTES", documents.rendered_bytes)?,
                state_bytes: number("PRDM_COLLAB_MAX_ENCODED_STATE_BYTES", documents.state_bytes)?,
            },
        })
    }
}
