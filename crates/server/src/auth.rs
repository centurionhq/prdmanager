//! Who is asking, resolved the way the Node server does it (`requireAppSession`,
//! `requireSuperadminSession`, `requireMemberOrg` and `resolveVisibleProject` in `packages/server`).
//! Every doubt is a refusal.
//!
//! A handler takes one of these as an argument, in a router whose state gives a [`SessionAuth`]:
//! [`Session`] (signed in), [`Superadmin`] (platform admin with 2FA), [`OrgAccess`] (member of the
//! `{org_slug}` of the path) or [`ProjectAccess`] (sees the `{project_slug}` of that organization).
//! They only read: the session is not renewed, and anything but `GET` and `HEAD` is refused because
//! the CSRF check of Node is not ported.

use std::sync::Arc;

use axum::{
    extract::{FromRef, FromRequestParts, RawPathParams},
    http::{header, request::Parts, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use sqlx::PgPool;

pub use crate::permissions::ProjectRole;
use crate::permissions::{can, Action};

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

/// What it takes to check a session. Cheap to clone.
#[derive(Clone)]
pub struct SessionAuth {
    pool: PgPool,
    secret: Arc<[u8]>,
    cookie_name: &'static str,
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
        }
    }

    /// The session token of the request's cookie, only if its signature is ours.
    fn signed_token(&self, headers: &HeaderMap) -> Option<String> {
        // Node joins repeated `Cookie` headers, and the first cookie with the name wins.
        let cookies = headers
            .get_all(header::COOKIE)
            .iter()
            .map(|value| String::from_utf8_lossy(value.as_bytes()))
            .collect::<Vec<_>>()
            .join("; ");
        let value = cookies.split(';').find_map(|pair| {
            let (name, value) = pair.split_once('=')?;
            (name.trim() == self.cookie_name).then(|| value.trim())
        })?;
        let value = value
            .strip_prefix('"')
            .map_or(value, |quoted| quoted.strip_suffix('"').unwrap_or(quoted));
        let value = percent_encoding::percent_decode_str(value)
            .decode_utf8()
            .ok()?;
        let (token, signature) = value.rsplit_once('.')?;
        let mut mac = Hmac::<Sha256>::new_from_slice(&self.secret).ok()?;
        mac.update(token.as_bytes());
        mac.verify_slice(&STANDARD.decode(signature).ok()?).ok()?;
        (!token.is_empty()).then(|| token.to_owned())
    }

    async fn session(&self, token: &str) -> Result<Session, AuthError> {
        let (user_id, email, name, two_factor_enabled): (String, String, String, bool) =
            sqlx::query_as(
                r#"SELECT u."id", u."email", u."name", COALESCE(u."twoFactorEnabled", false)
                   FROM "session" s JOIN "user" u ON u."id" = s."userId"
                   WHERE s."token" = $1 AND s."expiresAt" >= now()"#,
            )
            .bind(token)
            .fetch_optional(&self.pool)
            .await?
            .ok_or(AuthError::Unauthorized)?;
        Ok(Session {
            user_id,
            email,
            name,
            two_factor_enabled,
        })
    }

    async fn is_platform_admin(&self, user_id: &str) -> Result<bool, AuthError> {
        Ok(
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM platform_admins WHERE user_id = $1)")
                .bind(user_id)
                .fetch_one(&self.pool)
                .await?,
        )
    }

    /// A wrong slug and a user who is not a member are the same 404.
    async fn organization(&self, session: Session, slug: &str) -> Result<OrgAccess, AuthError> {
        let (org_id, org_name, role): (String, String, String) = sqlx::query_as(
            r#"SELECT o."id", o."name", m."role" FROM "organization" o
               JOIN "member" m ON m."organizationId" = o."id" AND m."userId" = $2
               WHERE o."slug" = $1"#,
        )
        .bind(slug)
        .bind(&session.user_id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(AuthError::NotFound)?;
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

    async fn project(&self, org: OrgAccess, slug: &str) -> Result<ProjectAccess, AuthError> {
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
            .ok_or(AuthError::NotFound)?;
        tx.commit().await?;

        // Owners and admins of the organization are admins of all its projects.
        let role = if org.role.is_admin() {
            ProjectRole::Admin
        } else {
            project_role
                .as_deref()
                .and_then(ProjectRole::parse)
                .ok_or(AuthError::NotFound)?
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
    /// [`AuthError::Forbidden`] unless the role may do `action`.
    pub fn require(&self, action: Action) -> Result<(), AuthError> {
        if can(self.role, action) {
            Ok(())
        } else {
            Err(AuthError::Forbidden)
        }
    }
}

/// A refusal, answered with the status and error envelope of the Node server.
#[derive(Debug)]
pub enum AuthError {
    /// No valid session.
    Unauthorized,
    /// Not allowed, or a method that would need the CSRF check.
    Forbidden,
    /// A platform admin who has not turned 2FA on.
    TwoFactorRequired,
    /// No such organization or project, or not one this user can see: never told apart.
    NotFound,
    /// The check could not be made.
    Internal,
}

impl From<sqlx::Error> for AuthError {
    fn from(error: sqlx::Error) -> Self {
        tracing::error!(%error, "session check failed");
        Self::Internal
    }
}

impl IntoResponse for AuthError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "unauthorized", "unauthorized"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "forbidden", "forbidden"),
            Self::TwoFactorRequired => (
                StatusCode::FORBIDDEN,
                "forbidden",
                "two-factor authentication required",
            ),
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found", "not found"),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal_error",
                "internal error",
            ),
        };
        let body = format!(r#"{{"error":{{"code":"{code}","message":"{message}"}}}}"#);
        (status, [(header::CONTENT_TYPE, "application/json")], body).into_response()
    }
}

/// The first step of every extractor: a method that only reads, and a live session.
async fn signed_in<S>(parts: &Parts, state: &S) -> Result<(SessionAuth, Session), AuthError>
where
    SessionAuth: FromRef<S>,
{
    if parts.method != Method::GET && parts.method != Method::HEAD {
        return Err(AuthError::Forbidden);
    }
    let auth = SessionAuth::from_ref(state);
    let token = auth
        .signed_token(&parts.headers)
        .ok_or(AuthError::Unauthorized)?;
    let session = auth.session(&token).await?;
    Ok((auth, session))
}

/// A parameter of the route's path. A route without it is a programming error, answered with a 500.
async fn path_param<S: Send + Sync>(
    parts: &mut Parts,
    state: &S,
    wanted: &str,
) -> Result<String, AuthError> {
    let params = RawPathParams::from_request_parts(parts, state)
        .await
        .map_err(|_| AuthError::NotFound)?;
    params
        .iter()
        .find_map(|(name, value)| (name == wanted).then(|| value.to_owned()))
        .ok_or(AuthError::Internal)
}

impl<S> FromRequestParts<S> for Session
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AuthError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Ok(signed_in(parts, state).await?.1)
    }
}

impl<S> FromRequestParts<S> for Superadmin
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AuthError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let (auth, session) = signed_in(parts, state).await?;
        if !auth.is_platform_admin(&session.user_id).await? {
            return Err(AuthError::Forbidden);
        }
        // Better-auth only creates the session of a 2FA user once the code is verified.
        if !session.two_factor_enabled {
            return Err(AuthError::TwoFactorRequired);
        }
        Ok(Self(session))
    }
}

impl<S> FromRequestParts<S> for OrgAccess
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AuthError;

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
    type Rejection = AuthError;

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
}
