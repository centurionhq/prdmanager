//! Who is asking, resolved the way the Node server does it (`requireAppSession`,
//! `requireSuperadminSession`, `requireMemberOrg` and `resolveVisibleProject` in `packages/server`).
//! Every doubt is a refusal.
//!
//! A handler takes one of these as an argument, in a router whose state gives a [`SessionAuth`]:
//! [`Session`] (signed in), [`Superadmin`] (platform admin with 2FA), [`OrgAccess`] (member of the
//! `{org_slug}` of the path) or [`ProjectAccess`] (sees the `{project_slug}` of that organization).
//! A `POST`, `PUT`, `PATCH` or `DELETE` passes the CSRF and origin check of Node before the session
//! is looked at; other methods than these, `GET` and `HEAD` are refused. The session is not renewed.
//!
//! `/api/auth/*`, in the formats of better-auth, is built on [`Cookies`], [`sessions`], [`password`],
//! [`RateLimits`] and [`mail`]; its routes are off unless `PRDM_GATEWAY_AUTH=1`.

mod bearer;
mod cookies;
mod csrf;
mod limits;
pub mod mail;
pub mod password;
pub(crate) mod routes;
pub mod sessions;

use std::{borrow::Cow, fmt::Write, sync::Arc};

use axum::{
    extract::{FromRef, FromRequestParts, RawPathParams},
    http::{header, request::Parts, HeaderMap, Method},
};
use sqlx::PgPool;

pub use crate::permissions::ProjectRole;
use crate::{
    error::ApiError,
    permissions::{can, Action},
};
pub(crate) use bearer::Windows;
pub use bearer::{BearerAuth, Scope, Token, TokenKind};
pub use cookies::{Cookie, CookieMode, Cookies};
pub use csrf::{issue as issue_csrf, Csrf};
pub use limits::{Attempt, RateLimits};
pub use routes::bootstrap;
pub(crate) use routes::is_email;

/// The name better-auth gives the session cookie (`buildAuth` in `packages/server`), from the
/// server's `NODE_ENV` and `PRDM_PUBLIC_URL`.
#[must_use]
pub fn session_cookie_name(node_env: Option<&str>, public_url: &str) -> &'static str {
    if node_env == Some("production") {
        "__Host-prdm.session_token"
    } else if public_url.starts_with("https://") {
        "__Secure-better-auth.session_token"
    } else {
        "better-auth.session_token"
    }
}

/// # Panics
/// If the system gives no randomness.
pub(crate) fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system gives randomness");
    bytes
}

/// The ids and tokens of better-auth: 32 characters, uniform over `[a-zA-Z0-9]`.
pub(crate) fn random_id() -> String {
    const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    random_string(32, ALPHABET)
}

/// Uniform over `alphabet`.
fn random_string(length: usize, alphabet: &[u8]) -> String {
    // Rejection sampling: the bytes above the last whole alphabet would favour its start.
    let limit = 256 - 256 % alphabet.len();
    let mut text = String::with_capacity(length);
    while text.len() < length {
        let byte = usize::from(random_bytes::<1>()[0]);
        if byte < limit {
            text.push(char::from(alphabet[byte % alphabet.len()]));
        }
    }
    text
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

/// What it takes to check a session. Cheap to clone.
#[derive(Clone)]
pub struct SessionAuth {
    pool: PgPool,
    secret: Arc<[u8]>,
    cookie_name: &'static str,
    trusted_origins: Arc<[String]>,
}

/// The value of the first cookie with that name, as it came. Node joins repeated `Cookie` headers.
fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let cookies = headers
        .get_all(header::COOKIE)
        .iter()
        .map(|value| String::from_utf8_lossy(value.as_bytes()))
        .collect::<Vec<Cow<'_, str>>>()
        .join("; ");
    let value = cookies.split(';').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        (key.trim() == name).then(|| value.trim())
    })?;
    Some(
        percent_encoding::percent_decode_str(value)
            .decode_utf8()
            .map_or_else(|_| value.to_owned(), Cow::into_owned),
    )
}

impl SessionAuth {
    /// `pool` must connect as `prdm_app`, so that row level security applies; `secret` is
    /// `BETTER_AUTH_SECRET` and `cookie_name` comes from [`session_cookie_name`].
    #[must_use]
    pub fn new(pool: PgPool, secret: &str, cookie_name: &'static str) -> Self {
        Self {
            pool,
            secret: secret.as_bytes().into(),
            cookie_name,
            trusted_origins: Arc::default(),
        }
    }

    /// `PRDM_TRUSTED_ORIGINS`. Without them, a mutating request needs `Sec-Fetch-Site: same-origin`.
    #[must_use]
    pub fn with_trusted_origins(mut self, origins: &[String]) -> Self {
        self.trusted_origins = origins.into();
        self
    }

    /// The session token of the request's cookie, only if its signature is ours.
    fn signed_token(&self, headers: &HeaderMap) -> Option<String> {
        cookies::verified(&self.secret, &cookie(headers, self.cookie_name)?)
    }

    async fn session(&self, token: &str) -> Result<Session, ApiError> {
        let (user_id, email, name, two_factor_enabled): (String, String, String, bool) =
            sqlx::query_as(
                r#"SELECT u."id", u."email", u."name", COALESCE(u."twoFactorEnabled", false)
                   FROM "session" s JOIN "user" u ON u."id" = s."userId"
                   WHERE s."token" = $1 AND s."expiresAt" >= now()"#,
            )
            .bind(token)
            .fetch_optional(&self.pool)
            .await?
            .ok_or(ApiError::unauthorized())?;
        Ok(Session {
            user_id,
            email,
            name,
            two_factor_enabled,
        })
    }

    /// The session of a websocket upgrade, and its token to look at it again with
    /// [`SessionAuth::session_user`]. No CSRF check: the caller checks the `Origin`.
    pub(crate) async fn socket_session(
        &self,
        headers: &HeaderMap,
    ) -> Result<(Session, String), ApiError> {
        let token = self.signed_token(headers).ok_or(ApiError::unauthorized())?;
        let session = self.session(&token).await?;
        Ok((session, token))
    }

    /// Whose session `token` is, while it lasts.
    pub(crate) async fn session_user(&self, token: &str) -> Result<String, ApiError> {
        Ok(self.session(token).await?.user_id)
    }

    /// The session state of an [`crate::state::AppState`].
    pub(crate) fn from_ref_state(state: &crate::state::AppState) -> Self {
        Self::from_ref(state)
    }

    /// The CSRF and origin check of a request that writes.
    pub(crate) fn check_csrf(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        csrf::check(headers, &self.trusted_origins)
    }

    /// The session, for a route that does not require one.
    pub(crate) async fn optional(&self, headers: &HeaderMap) -> Result<Option<Session>, ApiError> {
        let Some(token) = self.signed_token(headers) else {
            return Ok(None);
        };
        match self.session(&token).await {
            Ok(session) => Ok(Some(session)),
            Err(error) if error.message() == "unauthorized" => Ok(None),
            Err(error) => Err(error),
        }
    }

    async fn is_platform_admin(&self, user_id: &str) -> Result<bool, ApiError> {
        Ok(
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM platform_admins WHERE user_id = $1)")
                .bind(user_id)
                .fetch_one(&self.pool)
                .await?,
        )
    }

    /// A wrong slug and a user who is not a member are the same 404.
    async fn organization(&self, session: Session, slug: &str) -> Result<OrgAccess, ApiError> {
        let (org_id, org_name, role): (String, String, String) = sqlx::query_as(
            r#"SELECT o."id", o."name", m."role" FROM "organization" o
               JOIN "member" m ON m."organizationId" = o."id" AND m."userId" = $2
               WHERE o."slug" = $1"#,
        )
        .bind(slug)
        .bind(&session.user_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(ApiError::not_found())?;
        Ok(OrgAccess {
            session,
            org_id,
            org_slug: slug.to_owned(),
            org_name,
            // A role nobody knows gives nothing beyond being a member.
            role: match role.as_str() {
                "owner" => OrgRole::Owner,
                "admin" => OrgRole::Admin,
                _ => OrgRole::Member,
            },
        })
    }

    async fn project(&self, org: OrgAccess, slug: &str) -> Result<ProjectAccess, ApiError> {
        // Dropping the transaction rolls it back, and `app.org_id` goes with it.
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT set_config('app.org_id', $1, true)")
            .bind(&org.org_id)
            .execute(&mut *tx)
            .await?;
        // `org_id` is filtered here too: a slug is only unique within its organization.
        let (project_id, graph_project_id, project_role): (String, String, Option<String>) =
            sqlx::query_as(
                "SELECT p.id::text, p.graph_project_id, pm.role::text FROM projects p
             LEFT JOIN project_members pm
               ON pm.project_id = p.id AND pm.org_id = p.org_id AND pm.user_id = $3
             WHERE p.org_id = $1 AND p.slug = $2",
            )
            .bind(&org.org_id)
            .bind(slug)
            .bind(&org.session.user_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(ApiError::not_found())?;
        tx.commit().await?;

        // Owners and admins of the organization are admins of all its projects.
        let role = if org.role.is_admin() {
            ProjectRole::Admin
        } else {
            project_role
                .as_deref()
                .and_then(ProjectRole::parse)
                .ok_or(ApiError::not_found())?
        };
        Ok(ProjectAccess {
            user_id: org.session.user_id,
            org_id: org.org_id,
            org_role: org.role,
            project_id,
            graph_project_id,
            role,
        })
    }
}

/// A signed-in user.
#[derive(Debug, Clone)]
pub struct Session {
    pub user_id: String,
    pub email: String,
    pub name: String,
    pub two_factor_enabled: bool,
}

/// A platform admin whose sign-in passed 2FA. It gives no access to any organization.
#[derive(Debug, Clone)]
pub struct Superadmin(pub Session);

/// The role in an organization.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OrgRole {
    Owner,
    Admin,
    Member,
}

impl OrgRole {
    /// Owner or admin: what `isOrgAdmin` asks in Node.
    #[must_use]
    pub fn is_admin(self) -> bool {
        matches!(self, Self::Owner | Self::Admin)
    }
}

/// A signed-in member of the organization of the path.
#[derive(Debug, Clone)]
pub struct OrgAccess {
    pub session: Session,
    pub org_id: String,
    pub org_slug: String,
    pub org_name: String,
    pub role: OrgRole,
}

/// A signed-in user who can see the project of the path.
#[derive(Debug, Clone)]
pub struct ProjectAccess {
    pub user_id: String,
    pub org_id: String,
    pub org_role: OrgRole,
    pub project_id: String,
    /// The name of the project in the graph store.
    pub graph_project_id: String,
    pub role: ProjectRole,
}

impl ProjectAccess {
    /// # Errors
    /// 403 unless the role may do `action`.
    pub fn require(&self, action: Action) -> Result<(), ApiError> {
        if can(self.role, action) {
            Ok(())
        } else {
            Err(ApiError::forbidden())
        }
    }
}

/// The first step of every extractor: the CSRF check of a method that writes, and a live session.
async fn signed_in<S>(parts: &Parts, state: &S) -> Result<(SessionAuth, Session), ApiError>
where
    SessionAuth: FromRef<S>,
{
    let auth = SessionAuth::from_ref(state);
    match parts.method {
        Method::GET | Method::HEAD => {}
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE => {
            csrf::check(&parts.headers, &auth.trusted_origins)?;
        }
        _ => return Err(ApiError::forbidden()),
    }
    let token = auth
        .signed_token(&parts.headers)
        .ok_or(ApiError::unauthorized())?;
    let session = auth.session(&token).await?;
    Ok((auth, session))
}

/// A parameter of the route's path. A route without it is a programming error, answered with a 500.
async fn path_param<S: Send + Sync>(
    parts: &mut Parts,
    state: &S,
    wanted: &str,
) -> Result<String, ApiError> {
    let params = RawPathParams::from_request_parts(parts, state)
        .await
        .map_err(|_| ApiError::not_found())?;
    params
        .iter()
        .find_map(|(name, value)| (name == wanted).then(|| value.to_owned()))
        .ok_or_else(|| ApiError::internal("the route lacks a path parameter"))
}

impl<S> FromRequestParts<S> for Session
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Ok(signed_in(parts, state).await?.1)
    }
}

impl<S> FromRequestParts<S> for Superadmin
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let (auth, session) = signed_in(parts, state).await?;
        if !auth.is_platform_admin(&session.user_id).await? {
            return Err(ApiError::forbidden());
        }
        // Better-auth only creates the session of a 2FA user once the code is verified.
        if !session.two_factor_enabled {
            return Err(ApiError::forbidden_because(
                "two-factor authentication required",
            ));
        }
        Ok(Self(session))
    }
}

impl<S> FromRequestParts<S> for OrgAccess
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let (auth, session) = signed_in(parts, state).await?;
        let slug = path_param(parts, state, "org_slug").await?;
        auth.organization(session, &slug).await
    }
}

impl<S> FromRequestParts<S> for ProjectAccess
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let org = OrgAccess::from_request_parts(parts, state).await?;
        let slug = path_param(parts, state, "project_slug").await?;
        SessionAuth::from_ref(state).project(org, &slug).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Made with `signCookieValue` of `better-call` 1.4.6, the library Node signs with.
    const SIGNED: &str =
        "tok3nABCdefGHIjklMNOpqrSTUvwx012.Apq0mfeZ4PfDO6Qsc3KRGilq2fNzqw%2FEL7Fg3uoe58M%3D";

    #[tokio::test]
    async fn only_a_cookie_signed_by_node_with_the_secret_gives_a_token() {
        let pool = PgPool::connect_lazy("postgres://unused@127.0.0.1:1/unused").unwrap();
        let name = session_cookie_name(None, "http://localhost:4601");
        let token = |secret: &str, cookie: String| {
            let mut headers = HeaderMap::new();
            headers.insert(header::COOKIE, cookie.parse().unwrap());
            SessionAuth::new(pool.clone(), secret, name).signed_token(&headers)
        };
        let secret = "test-secret-test-secret-test-secret-0001";

        assert_eq!(
            token(secret, format!("a=1; {name}={SIGNED}")).as_deref(),
            Some("tok3nABCdefGHIjklMNOpqrSTUvwx012")
        );
        for (secret, cookie) in [
            (
                "another-secret-another-secret-another-01",
                format!("{name}={SIGNED}"),
            ),
            (secret, format!("{name}=x{SIGNED}")),
            (secret, format!("{name}=tok3nABCdefGHIjklMNOpqrSTUvwx012")),
            (secret, format!("__Host-{name}={SIGNED}")),
        ] {
            assert_eq!(token(secret, cookie.clone()), None, "{cookie}");
        }
    }

    #[tokio::test]
    async fn a_request_that_writes_passes_csrf_before_the_session_is_looked_at() {
        let pool = PgPool::connect_lazy("postgres://unused@127.0.0.1:1/unused").unwrap();
        let auth = SessionAuth::new(pool, "secret", "c");
        let status = |headers: &[(&str, &str)]| {
            let mut request = axum::http::Request::post("/");
            for (name, value) in headers {
                request = request.header(*name, *value);
            }
            let mut parts = request.body(()).unwrap().into_parts().0;
            let auth = auth.clone();
            async move {
                let refused = Session::from_request_parts(&mut parts, &auth).await;
                refused.unwrap_err().message().to_owned()
            }
        };
        assert_eq!(status(&[]).await, "cross-site request blocked");
        let same = ("sec-fetch-site", "same-origin");
        assert_eq!(status(&[same]).await, "invalid csrf token");
        // A token of `@fastify/csrf` for this secret: what is missing now is the session.
        let cookie = ("cookie", "_csrf=fKD4-uuK_fjs07idkqhYERAO");
        let token = (
            "x-csrf-token",
            "4oboBt9J-wERJbZfULl9ZOwL3qLdOcWjyBuKZRbNqBLlGnb6e0HQ",
        );
        assert_eq!(status(&[same, cookie, token]).await, "unauthorized");
    }
}
