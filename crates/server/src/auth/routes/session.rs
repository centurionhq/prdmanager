//! Reading and ending sessions: `/get-session`, `/sign-out` and the lists and revocations.

use axum::{
    http::{header, HeaderValue},
    response::Response,
};
use chrono::{Duration, Utc};
use serde_json::{json, Value};

use super::{
    call::Call,
    records::SessionRow,
    reply::{codes, Failure, Reply},
    request::{self, Kind},
};
use crate::auth::{sessions, Cookie};

/// `freshAge`: listing needs a sign-in of less than a day ago.
const FRESH_HOURS: i64 = 24;

pub(super) async fn get(call: &mut Call<'_>, query: Option<&str>) -> Result<Reply, Failure> {
    let refresh = !form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .any(|(name, value)| name == "disableRefresh" && !value.is_empty());
    let body = call.current(refresh).await?.map_or(
        Value::Null,
        |current| json!({ "session": current.session.json(), "user": current.user.json() }),
    );
    Ok(Reply::json(body))
}

/// What `/get-session` says of itself, whatever it answers.
pub(super) fn uncached(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    response
}

pub(super) async fn sign_out(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check(
        "body",
        body,
        &[
            ("callbackURL", Kind::OptStr),
            ("disableRedirect", Kind::OptBool),
            ("state", Kind::OptStr),
        ],
    )?;
    if let Some(token) = call.cookie(Cookie::SessionToken) {
        sessions::delete(&call.shared.pool, &token).await?;
    }
    call.clear_session(true);
    Ok(Reply::json(json!({ "success": true })))
}

pub(super) async fn list(call: &mut Call<'_>) -> Result<Reply, Failure> {
    let current = call.signed_in().await?;
    if Utc::now() - current.session.created_at >= Duration::hours(FRESH_HOURS) {
        return Err(codes::SESSION_NOT_FRESH.into());
    }
    let sessions = SessionRow::active(&call.shared.pool, &current.user.id).await?;
    let list = sessions.iter().map(SessionRow::json).collect::<Vec<_>>();
    Ok(Reply::json(Value::Array(list)))
}

pub(super) async fn revoke(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check("body", body, &[("token", Kind::Str)])?;
    let current = call.signed_in().await?;
    let token = request::text(body, "token").unwrap_or_default();
    let pool = &call.shared.pool;
    // Only a session of one's own; the answer does not tell whether the token was anyone's.
    let found = SessionRow::by_token(pool, token).await?;
    if found.is_some_and(|session| session.user_id == current.user.id) {
        sessions::delete(pool, token).await?;
    }
    if token == current.session.token {
        call.clear_session(true);
    }
    Ok(Reply::json(json!({ "status": true })))
}

pub(super) async fn revoke_all(call: &mut Call<'_>) -> Result<Reply, Failure> {
    let current = call.signed_in().await?;
    sessions::delete_all(&call.shared.pool, &current.user.id).await?;
    call.clear_session(true);
    Ok(Reply::json(json!({ "status": true })))
}
