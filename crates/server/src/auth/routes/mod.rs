//! `/api/auth/*` as Node serves it over better-auth 1.7.32 (`register-auth.ts`), on the same rows,
//! cookies and secret. Only with `PRDM_GATEWAY_AUTH=1`; without it the gateway forwards these paths
//! to Node, and that is the default until the cutover.
//!
//! A request passes, in this order: the `Host` guard, the body parser, the list of routes, the
//! attempt limits, the origin check and the route.

pub mod bootstrap;
mod call;
mod origin;
mod password_routes;
mod records;
mod reply;
mod request;
mod secrets;
mod session;
mod sign_in;
mod two_factor;
mod two_factor_verify;
mod verification;

pub(crate) use request::is_email;

use std::{net::SocketAddr, sync::Arc};

use axum::{
    body::to_bytes,
    extract::{ConnectInfo, Request, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use serde_json::Value;
use sqlx::PgPool;

use self::{
    call::Call,
    origin::Origins,
    reply::{Failure, Jar, Reply},
    request::Body,
};
use super::{mail::Mailer, Attempt, CookieMode, Cookies, RateLimits};
use crate::{error::ApiError, forwarded, state::Settings};

const PREFIX: &str = "/api/auth";
/// Fastify's default `bodyLimit`.
const BODY_LIMIT: usize = 1024 * 1024;
const JSON: &str = "application/json";

/// What the routes share.
pub(super) struct Shared {
    pool: PgPool,
    cookies: Cookies,
    origins: Origins,
    limits: RateLimits,
    /// `BETTER_AUTH_SECRET`: it encrypts the two-factor columns.
    secret: String,
    mailer: Mailer,
    /// The `baseURL` of better-auth: the public origin and [`PREFIX`].
    base_url: String,
    /// The `Host` every request must name.
    host: String,
    trust_proxy: bool,
}

/// The routes, if the settings ask for them.
pub(crate) fn router<S: Clone + Send + Sync + 'static>(
    settings: &Settings,
    pool: PgPool,
    trust_proxy: bool,
) -> Option<Router<S>> {
    let auth = settings.auth.as_ref()?;
    let public = &settings.public_url;
    let host = public.host_str().unwrap_or_default();
    let shared = Shared {
        pool,
        cookies: Cookies::new(
            &settings.secret,
            CookieMode::new(settings.node_env.as_deref(), &settings.audience),
        ),
        origins: Origins::new(public, auth.trusted_origins.iter().cloned()),
        limits: RateLimits::default(),
        secret: settings.secret.clone(),
        mailer: auth.mailer.clone(),
        base_url: format!("{}{PREFIX}", public.origin().ascii_serialization()),
        host: public
            .port()
            .map_or_else(|| host.to_owned(), |port| format!("{host}:{port}")),
        trust_proxy,
    };
    let routes = Router::new()
        .route("/api/auth/{*path}", any(dispatch))
        .with_state(Arc::new(shared));
    Some(routes)
}

async fn dispatch(
    State(shared): State<Arc<Shared>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
) -> Response {
    let (parts, body) = request.into_parts();
    let headers = &parts.headers;
    if host_of(headers, shared.trust_proxy && peer.ip().is_loopback()) != Some(&shared.host) {
        return ApiError::not_found_because("route not found").into_response();
    }
    let body = if matches!(parts.method, Method::GET | Method::HEAD) {
        Body::Absent
    } else {
        let Ok(bytes) = to_bytes(body, BODY_LIMIT).await else {
            let why = "request body exceeds the allowed limit for this endpoint";
            return ApiError::payload_too_large(why).into_response();
        };
        match request::parse(headers, &bytes) {
            Ok(body) => body,
            Err(failure) => return failure.into_response(),
        }
    };
    let mut call = Call {
        shared: &shared,
        headers,
        ip: forwarded::client_ip(headers, peer.ip(), shared.trust_proxy),
        jar: Jar::new(shared.cookies.clone()),
    };
    let path = parts.uri.path().strip_prefix(PREFIX).unwrap_or_default();
    let answer = serve(&mut call, &parts.method, path, parts.uri.query(), &body).await;
    let response = match answer {
        Ok(response) => response,
        Err(failure) => failure.into_response(),
    };
    call.jar.attach(response)
}

/// `resolveRequestHost`: `X-Forwarded-Host` counts only from the front proxy.
fn host_of(headers: &HeaderMap, trusted: bool) -> Option<&str> {
    let text = |name| headers.get(name).and_then(|value| value.to_str().ok());
    text("x-forwarded-host")
        .filter(|value| trusted && !value.is_empty())
        .map(|value| value.split(',').next().unwrap_or_default().trim())
        .or_else(|| text(header::HOST.as_str()))
}

/// The token of `GET /reset-password/:token`.
fn reset_link<'a>(method: &Method, path: &'a str) -> Option<&'a str> {
    path.strip_prefix("/reset-password/")
        .filter(|token| !token.is_empty() && !token.contains('/'))
        .filter(|_| *method == Method::GET)
}

/// `AUTH_ALLOWED_PATHS`, and the redemption of backup codes, which Node does not serve.
const ALLOWED: [&str; 14] = [
    "/sign-in/email",
    "/sign-out",
    "/get-session",
    "/request-password-reset",
    "/reset-password",
    "/change-password",
    "/list-sessions",
    "/revoke-session",
    "/revoke-sessions",
    "/two-factor/enable",
    "/two-factor/get-totp-uri",
    "/two-factor/verify-totp",
    "/two-factor/verify-backup-code",
    "/two-factor/disable",
];

async fn serve(
    call: &mut Call<'_>,
    method: &Method,
    path: &str,
    query: Option<&str>,
    body: &Body,
) -> Result<Response, Failure> {
    let token = reset_link(method, path);
    if token.is_none() && !ALLOWED.contains(&path) {
        return Err(ApiError::not_found_because("route not found").into());
    }
    if let Some(response) = limit(call, path, body).await? {
        return Ok(response);
    }
    let post = *method == Method::POST;
    let get = *method == Method::GET;
    if let Some(token) = token {
        return answer(password_routes::callback(call, token, query).await);
    }
    if path == "/get-session" && (get || post) {
        if post {
            call.shared.origins.guard_post(call.headers, &Value::Null)?;
            let refusal = Failure::from(reply::codes::METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED);
            return Ok(session::uncached(refusal.into_response()));
        }
        return answer(session::get(call, query).await).map(session::uncached);
    }
    if get && path == "/list-sessions" {
        return answer(session::list(call).await);
    }
    // better-call knows no such method on this path.
    if !post || path == "/list-sessions" || path == "/get-session" {
        let kind = [(header::CONTENT_TYPE, "application/octet-stream")];
        return Ok((StatusCode::NOT_FOUND, kind).into_response());
    }
    let allowed = if path == "/sign-in/email" {
        "application/x-www-form-urlencoded, application/json"
    } else {
        JSON
    };
    let body = request::json_body(call.headers, body, allowed)?;
    call.shared.origins.guard_post(call.headers, &body)?;
    answer(match path {
        "/sign-in/email" => sign_in::email(call, &body).await,
        "/sign-out" => session::sign_out(call, &body).await,
        "/request-password-reset" => password_routes::request_reset(call, &body).await,
        "/reset-password" => password_routes::reset(call, &body, query).await,
        "/change-password" => password_routes::change(call, &body).await,
        "/revoke-session" => session::revoke(call, &body).await,
        "/revoke-sessions" => session::revoke_all(call).await,
        "/two-factor/enable" => two_factor::enable(call, &body).await,
        "/two-factor/get-totp-uri" => two_factor::totp_uri(call, &body).await,
        "/two-factor/disable" => two_factor::disable(call, &body).await,
        "/two-factor/verify-totp" => two_factor_verify::totp(call, &body).await,
        "/two-factor/verify-backup-code" => two_factor_verify::backup_code(call, &body).await,
        _ => Err(ApiError::not_found_because("route not found").into()),
    })
}

fn answer(reply: Result<Reply, Failure>) -> Result<Response, Failure> {
    reply.map(IntoResponse::into_response)
}

/// The attempt limits of `auth-rate-limits.ts`. Whoever is signed in is counted by user id.
async fn limit(call: &mut Call<'_>, path: &str, body: &Body) -> Result<Option<Response>, Failure> {
    let email = body
        .value()
        .and_then(|body| request::text(body, "email"))
        .unwrap_or_default();
    // These check the password of whoever is signed in.
    let session_password = matches!(
        path,
        "/two-factor/enable" | "/two-factor/get-totp-uri" | "/two-factor/disable"
    );
    let user_id = match call.cookie(super::Cookie::SessionToken) {
        Some(token) if session_password || path == "/change-password" => {
            records::SessionRow::by_token(&call.shared.pool, &token)
                .await?
                .map(|session| session.user_id)
        }
        _ => None,
    };
    let user_id = user_id.as_deref();
    let attempt = match path {
        "/sign-in/email" => Attempt::SignIn { email },
        "/request-password-reset" => Attempt::PasswordReset { email },
        "/change-password" => Attempt::ChangePassword { user_id },
        _ if session_password => Attempt::TwoFactorPassword { user_id },
        _ => return Ok(None),
    };
    Ok(call
        .shared
        .limits
        .check(attempt, call.ip)
        .err()
        .map(|seconds| {
            let retry = [(header::RETRY_AFTER, seconds.to_string())];
            (retry, ApiError::rate_limited()).into_response()
        }))
}
