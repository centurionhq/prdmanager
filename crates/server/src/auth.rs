//! The session and project role of a request, resolved the way the Node server does it
//! (`requireAppSession`, `requireMemberOrg` and `resolveVisibleProject` in `packages/server`).
//! Every doubt is a refusal.
//!
//! A handler takes [`ProjectAccess`] as an argument, on a path with `{org_slug}` and `{project_slug}`,
//! in a router whose state gives a [`SessionAuth`]. It only reads: the session is not renewed, and
//! anything but `GET` and `HEAD` is refused because the CSRF check of Node is not ported.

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

    async fn resolve(
        &self,
        token: &str,
        org_slug: &str,
        project_slug: &str,
    ) -> Result<ProjectAccess, AuthError> {
        // Dropping the transaction rolls it back, and `app.org_id` goes with it.
        let mut tx = self.pool.begin().await?;
        let user_id: String = sqlx::query_scalar(
            r#"SELECT s."userId" FROM "session" s JOIN "user" u ON u."id" = s."userId"
               WHERE s."token" = $1 AND s."expiresAt" >= now()"#,
        )
        .bind(token)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AuthError::Unauthorized)?;

        let (org_id, org_role): (String, String) = sqlx::query_as(
            r#"SELECT o."id", m."role" FROM "organization" o
               JOIN "member" m ON m."organizationId" = o."id" AND m."userId" = $2
               WHERE o."slug" = $1"#,
        )
        .bind(org_slug)
        .bind(&user_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AuthError::NotFound)?;

        sqlx::query("SELECT set_config('app.org_id', $1, true)")
            .bind(&org_id)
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
            .bind(&org_id)
            .bind(project_slug)
            .bind(&user_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(AuthError::NotFound)?;
        tx.commit().await?;

        // Owners and admins of the organization are admins of all its projects.
        let role = if matches!(org_role.as_str(), "owner" | "admin") {
            ProjectRole::Admin
        } else {
            project_role
                .as_deref()
                .and_then(ProjectRole::parse)
                .ok_or(AuthError::NotFound)?
        };
        Ok(ProjectAccess {
            user_id,
            org_id,
            project_id,
            graph_project_id,
            role,
        })
    }
}

/// The effective role in a project (`packages/contracts/src/permissions.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProjectRole {
    Admin,
    Editor,
    Developer,
    Commenter,
    Viewer,
}

impl ProjectRole {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "admin" => Some(Self::Admin),
            "editor" => Some(Self::Editor),
            "developer" => Some(Self::Developer),
            "commenter" => Some(Self::Commenter),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }
}

/// A signed-in user who can see the project of the path.
#[derive(Debug, Clone)]
pub struct ProjectAccess {
    pub user_id: String,
    pub org_id: String,
    pub project_id: String,
    /// The name of the project in the graph store.
    pub graph_project_id: String,
    pub role: ProjectRole,
}

/// A refusal, answered with the status and error envelope of the Node server.
#[derive(Debug)]
pub enum AuthError {
    /// No valid session.
    Unauthorized,
    /// A method that would need the CSRF check.
    Forbidden,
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

impl<S> FromRequestParts<S> for ProjectAccess
where
    SessionAuth: FromRef<S>,
    S: Send + Sync,
{
    type Rejection = AuthError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        if parts.method != Method::GET && parts.method != Method::HEAD {
            return Err(AuthError::Forbidden);
        }
        let auth = SessionAuth::from_ref(state);
        let token = auth
            .signed_token(&parts.headers)
            .ok_or(AuthError::Unauthorized)?;
        let params = RawPathParams::from_request_parts(parts, state)
            .await
            .map_err(|_| AuthError::NotFound)?;
        let param = |wanted: &str| {
            params
                .iter()
                .find_map(|(name, value)| (name == wanted).then_some(value))
                .ok_or(AuthError::Internal)
        };
        auth.resolve(&token, param("org_slug")?, param("project_slug")?)
            .await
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
