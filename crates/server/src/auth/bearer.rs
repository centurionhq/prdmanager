//! API tokens, as `packages/server/src/auth/bearer-auth.ts` checks them: no cookie, then the header,
//! then the format and checksum of the token, and only then the database. Every refusal counts against
//! the caller's address; a good token never does.
//!
//! A handler takes a [`Token`] as an argument, in a router whose state gives a [`BearerAuth`], and then
//! asks for the scope it needs with [`Token::require`] (`bearer-access-prehandler.ts`).

use std::{
    collections::HashMap,
    fmt::Write,
    hash::Hash,
    net::{IpAddr, SocketAddr},
    sync::{Arc, LazyLock, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, FromRef, FromRequestParts},
    http::{header, request::Parts, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use regex::Regex;
use sha2::{Digest, Sha256};
use sqlx::PgPool;

use super::csrf::joined;
use crate::{error::ApiError, forwarded};

const MAX_FAILURES: u32 = 20;
const WINDOW: Duration = Duration::from_secs(15 * 60);
/// Keys remembered at once, as the store of `@fastify/rate-limit`.
const MAX_KEYS: usize = 5000;

/// What it takes to check a token. Cheap to clone; the clones count failures together.
#[derive(Clone)]
pub struct BearerAuth {
    pool: PgPool,
    failures: Arc<Mutex<Windows<IpAddr>>>,
    trust_proxy: bool,
    trusted_origins: Arc<[String]>,
}

/// The kind of a token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenKind {
    Personal,
    ProjectCi,
}

impl TokenKind {
    /// The name in the database.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Personal => "personal",
            Self::ProjectCi => "project_ci",
        }
    }

    /// `ALLOWED_SCOPES_BY_KIND` of `packages/db`.
    fn may_hold(self, scope: Scope) -> bool {
        match self {
            Self::Personal => scope != Scope::ReportsBaseline,
            Self::ProjectCi => matches!(
                scope,
                Scope::GovernanceRead | Scope::ReportsWrite | Scope::ReportsBaseline
            ),
        }
    }
}

/// What a route asks of a token.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    McpRead,
    McpWrite,
    GovernanceRead,
    ReportsWrite,
    ReportsBaseline,
    ImportWrite,
}

impl Scope {
    /// The name in the database.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::McpRead => "mcp:read",
            Self::McpWrite => "mcp:write",
            Self::GovernanceRead => "governance:read",
            Self::ReportsWrite => "reports:write",
            Self::ReportsBaseline => "reports:baseline",
            Self::ImportWrite => "import:write",
        }
    }
}

/// A live token. It says nothing about the role of its user: check that too.
#[derive(Debug, Clone)]
pub struct Token {
    pub token_id: String,
    pub org_id: String,
    pub kind: TokenKind,
    /// `None` for a CI token.
    pub user_id: Option<String>,
    /// `None`: every project its user can see.
    pub project_ids: Option<Vec<String>>,
    pub scopes: Vec<String>,
}

impl Token {
    /// # Errors
    /// 403 if this kind of token may never hold the scope, or this one does not.
    pub fn require(&self, scope: Scope) -> Result<(), ApiError> {
        let name = scope.as_str();
        if !self.kind.may_hold(scope) {
            let kind = self.kind.as_str();
            return Err(ApiError::forbidden_because(format!(
                "scope {name} is not allowed for {kind} tokens"
            )));
        }
        if !self.scopes.iter().any(|held| held == name) {
            return Err(ApiError::forbidden_because(format!(
                "token does not carry the {name} scope"
            )));
        }
        Ok(())
    }
}

/// Hits per key, in windows that start at the first one (`@fastify/rate-limit`).
pub(crate) struct Windows<K>(HashMap<K, (Instant, u32)>);

impl<K> Default for Windows<K> {
    fn default() -> Self {
        Self(HashMap::new())
    }
}

impl<K: Clone + Eq + Hash> Windows<K> {
    /// Counts one; `false` once the key is over `max` in this window.
    pub(crate) fn count(&mut self, key: K, now: Instant, max: u32, window: Duration) -> bool {
        if self.0.len() >= MAX_KEYS && !self.0.contains_key(&key) {
            let oldest = self.0.iter().min_by_key(|(_, (start, _))| *start);
            if let Some(oldest) = oldest.map(|(key, _)| key.clone()) {
                self.0.remove(&oldest);
            }
        }
        let entry = self.0.entry(key).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 0);
        }
        entry.1 = entry.1.saturating_add(1);
        entry.1 <= max
    }

    /// The seconds left of the window of `key`, for `retry-after`.
    pub(crate) fn seconds_left(&self, key: &K, now: Instant, window: Duration) -> u64 {
        let started = self.0.get(key).map_or(now, |(start, _)| *start);
        window
            .saturating_sub(now.duration_since(started))
            .as_millis()
            .div_ceil(1000)
            .try_into()
            .unwrap_or(u64::MAX)
    }
}

/// The secret of a well-formed token whose checksum is right (`parseTokenString`).
fn secret_of(value: &str) -> Option<&str> {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:prdm_pat_|prdm_ci_)([0-9a-f]{16})([0-9]{2})\.([A-Za-z0-9_-]{32,64})$")
            .expect("the pattern is valid")
    });
    let parts = TOKEN.captures(value)?;
    let sum: u32 = parts[1].bytes().map(u32::from).sum();
    (format!("{:02}", sum % 100) == parts[2]).then_some(parts.get(3)?.as_str())
}

/// The token of `Authorization: Bearer <token>`. Only the first header counts, as in Node.
fn bearer_value(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let rest = value.strip_prefix("Bearer")?;
    rest.starts_with([' ', '\t'])
        .then(|| rest.trim_start_matches([' ', '\t']))
}

type Row = (
    String,
    String,
    String,
    Option<String>,
    Option<Vec<String>>,
    Vec<String>,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
);

impl BearerAuth {
    /// `pool` connects as `prdm_app`. `trust_proxy` and `trusted_origins` are those of the server.
    #[must_use]
    pub fn new(pool: PgPool, trust_proxy: bool, trusted_origins: &[String]) -> Self {
        Self {
            pool,
            failures: Arc::default(),
            trust_proxy,
            trusted_origins: trusted_origins.into(),
        }
    }

    /// `rejectUntrustedOrigin`: the answer for a request whose `Origin` is there and is not trusted.
    /// Each Bearer route that a browser could call asks for it.
    #[must_use]
    pub fn refused_origin(&self, headers: &HeaderMap) -> Option<Response> {
        let origin = joined(headers, header::ORIGIN.as_str())?;
        (!self.trusted_origins.contains(&origin)).then(|| {
            let body = serde_json::json!({ "error": "origin_not_allowed" });
            (StatusCode::FORBIDDEN, Json(body)).into_response()
        })
    }

    async fn token(&self, headers: &HeaderMap) -> Result<Option<Token>, ApiError> {
        if headers
            .get_all(header::COOKIE)
            .iter()
            .any(|value| !value.is_empty())
        {
            return Ok(None);
        }
        let Some(secret) = bearer_value(headers).and_then(secret_of) else {
            return Ok(None);
        };
        let mut hash = String::new();
        for byte in Sha256::digest(secret) {
            write!(hash, "{byte:02x}").map_err(ApiError::internal)?;
        }
        let row: Option<Row> = sqlx::query_as(
            "SELECT id::text, org_id, kind::text, user_id, project_ids::text[], scopes, expires_at,
                    revoked_at
             FROM resolve_token($1)",
        )
        .bind(hash)
        .fetch_optional(&self.pool)
        .await?;
        let now = Utc::now();
        let Some((token_id, org_id, kind, user_id, project_ids, scopes, expires_at, None)) = row
        else {
            return Ok(None);
        };
        if expires_at <= now {
            return Ok(None);
        }
        let kind = if kind == "personal" {
            TokenKind::Personal
        } else {
            TokenKind::ProjectCi
        };
        self.touch(&org_id, &token_id, now).await?;
        Ok(Some(Token {
            token_id,
            org_id,
            kind,
            user_id,
            project_ids,
            scopes,
        }))
    }

    /// `last_used_at`, written at most once a minute.
    async fn touch(
        &self,
        org_id: &str,
        token_id: &str,
        now: DateTime<Utc>,
    ) -> Result<(), ApiError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT set_config('app.org_id', $1, true)")
            .bind(org_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "UPDATE api_tokens SET last_used_at = $2
             WHERE id = $1::uuid AND (last_used_at IS NULL OR last_used_at < $3)",
        )
        .bind(token_id)
        .bind(now)
        .bind(now - chrono::Duration::minutes(1))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }
}

impl<S> FromRequestParts<S> for Token
where
    BearerAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let auth = BearerAuth::from_ref(state);
        if let Some(token) = auth.token(&parts.headers).await? {
            return Ok(token);
        }
        let ConnectInfo(peer) = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .ok_or_else(|| ApiError::internal("the server does not tell the peer's address"))?;
        let address = forwarded::client_ip(&parts.headers, peer.ip(), auth.trust_proxy);
        let allowed = auth
            .failures
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .count(address, Instant::now(), MAX_FAILURES, WINDOW);
        Err(if allowed {
            ApiError::unauthorized()
        } else {
            ApiError::rate_limited()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The checksum of sixteen zeros is 68.
    const GOOD: &str = "prdm_pat_000000000000000068.abcdefghijklmnopqrstuvwxyzABCDEF";

    #[test]
    fn only_a_well_formed_token_reaches_the_database() {
        assert_eq!(secret_of(GOOD), Some("abcdefghijklmnopqrstuvwxyzABCDEF"));
        for bad in [
            GOOD.replace("68.", "69."),
            GOOD.replace("prdm_pat_", "prdm_"),
            GOOD[..GOOD.len() - 1].to_owned(),
            format!("{GOOD} "),
        ] {
            assert_eq!(secret_of(&bad), None, "{bad}");
        }
    }

    #[test]
    fn an_address_has_twenty_failures_every_fifteen_minutes() {
        let mut failures = Windows::default();
        let (one, other) = ("10.0.0.1".parse().unwrap(), "10.0.0.2".parse().unwrap());
        let start = Instant::now();
        let mut count = |key: IpAddr, at| failures.count(key, at, MAX_FAILURES, WINDOW);
        assert!((0..20).all(|_| count(one, start)));
        assert!(!count(one, start + Duration::from_secs(14 * 60)));
        assert!(count(other, start));
        assert!(count(one, start + WINDOW));
    }

    #[tokio::test]
    async fn refusals_before_the_database_count_against_the_client() {
        // Nobody listens there: reaching the database would be a 500.
        let pool = PgPool::connect_lazy("postgres://unused@127.0.0.1:1/unused").unwrap();
        let auth = BearerAuth::new(pool, true, &[]);
        let refusal = |forwarded: &'static str, extra: (&'static str, &'static str)| {
            let auth = auth.clone();
            async move {
                let mut request = axum::http::Request::get("/")
                    .header("x-forwarded-for", forwarded)
                    .header(extra.0, extra.1)
                    .body(())
                    .unwrap();
                let peer: SocketAddr = "127.0.0.1:1".parse().unwrap();
                request.extensions_mut().insert(ConnectInfo(peer));
                let mut parts = request.into_parts().0;
                let refused = Token::from_request_parts(&mut parts, &auth).await;
                refused.unwrap_err().into_response().status().as_u16()
            }
        };
        for _ in 0..10 {
            assert_eq!(refusal("10.0.0.1", ("authorization", "Basic x")).await, 401);
            // A cookie is refused even next to a good token.
            assert_eq!(refusal("10.0.0.1", ("cookie", "a=1")).await, 401);
        }
        assert_eq!(
            refusal("10.0.0.1", ("authorization", "Bearer x")).await,
            429
        );
        assert_eq!(
            refusal("10.0.0.2", ("authorization", "Bearer x")).await,
            401
        );
    }
}
