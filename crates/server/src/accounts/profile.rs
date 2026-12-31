//! The writes of the profile: the handle, set once, the work profile and the language.

use std::sync::LazyLock;

use axum::{extract::State, Json};
use regex::Regex;
use serde_json::{json, Value};

use super::input::{invalid, Payload};
use crate::{auth::Session, error::ApiError, state::AppState};

type Reply = Result<Json<Value>, ApiError>;

static HANDLE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9._-]{1,64}$").expect("the pattern is valid"));

/// A field of `req.body ?? {}`.
fn field<'a>(payload: &'a Payload, name: &str) -> Result<&'a str, ApiError> {
    payload
        .object()?
        .get(name)
        .and_then(Value::as_str)
        .ok_or_else(invalid)
}

pub(super) async fn set_handle(
    State(state): State<AppState>,
    session: Session,
    payload: Payload,
) -> Reply {
    let handle = field(&payload, "handle")?;
    if !HANDLE.is_match(handle) {
        return Err(invalid());
    }
    let has_one: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM user_profile WHERE user_id = $1)")
            .bind(&session.user_id)
            .fetch_one(state.pool())
            .await?;
    if has_one {
        return Err(ApiError::conflict(
            "handle is already set and cannot be changed",
        ));
    }
    sqlx::query("INSERT INTO user_profile (user_id, handle) VALUES ($1,$2)")
        .bind(&session.user_id)
        .bind(handle)
        .execute(state.pool())
        .await
        .map_err(|error| match &error {
            // In use, or used before by someone else.
            sqlx::Error::Database(db) if db.is_unique_violation() => {
                ApiError::conflict(format!("handle \"{handle}\" is not available"))
            }
            _ => error.into(),
        })?;
    Ok(Json(json!({ "handle": handle })))
}

/// A routing preference of the user, not a permission: no organization and no audit row.
pub(super) async fn set_work_profile(
    State(state): State<AppState>,
    session: Session,
    payload: Payload,
) -> Reply {
    let profile = field(&payload, "workProfile")?;
    if !matches!(profile, "negocio" | "producto" | "developer") {
        return Err(invalid());
    }
    sqlx::query(
        "INSERT INTO user_work_profile (user_id, profile) VALUES ($1,$2)
         ON CONFLICT (user_id) DO UPDATE SET profile = excluded.profile, updated_at = now()",
    )
    .bind(&session.user_id)
    .bind(profile)
    .execute(state.pool())
    .await?;
    Ok(Json(json!({ "workProfile": profile })))
}

/// The language of the interface, one of those `user_locale` takes. Like the work profile, a
/// preference of the user: no organization and no audit row.
pub(super) async fn set_locale(
    State(state): State<AppState>,
    session: Session,
    payload: Payload,
) -> Reply {
    let locale = field(&payload, "locale")?;
    if !matches!(locale, "en" | "zh" | "es") {
        return Err(invalid());
    }
    sqlx::query(
        "INSERT INTO user_locale (user_id, locale) VALUES ($1,$2)
         ON CONFLICT (user_id) DO UPDATE SET locale = excluded.locale, updated_at = now()",
    )
    .bind(&session.user_id)
    .bind(locale)
    .execute(state.pool())
    .await?;
    Ok(Json(json!({ "locale": locale })))
}
