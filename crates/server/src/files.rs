//! Reads of files and binary content (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].

use std::collections::HashMap;

use axum::{
    extract::{Path, State},
    http::{header, HeaderName, HeaderValue},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, SecondsFormat, Utc};
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{auth::ProjectAccess, error::ApiError, permissions::Action, state::AppState};

macro_rules! project {
    ($rest:literal) => {
        concat!(
            "/api/app/organizations/{org_slug}/projects/{project_slug}",
            $rest
        )
    };
}

/// What `encodeURIComponent` escapes, plus `'()*`.
const FILE_NAME: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~');

type Params = Path<HashMap<String, String>>;

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route(
            project!("/construir/conversations/{conversation_id}/attachments"),
            get(attachments),
        )
        .route(
            project!(
                "/construir/conversations/{conversation_id}/attachments/{attachment_id}/content"
            ),
            get(attachment_content),
        )
}

/// The id a path names. Only the hyphenated form, as `z.uuid()`; anything else is not found.
fn id(params: &HashMap<String, String>, name: &str) -> Result<Uuid, ApiError> {
    params
        .get(name)
        .filter(|value| value.len() == 36)
        .and_then(|value| Uuid::try_parse(value).ok())
        .ok_or_else(ApiError::not_found)
}

fn iso(date: DateTime<Utc>) -> String {
    date.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// A file that is only ever downloaded: never shown in the page, and allowed to run and load nothing.
fn download(media_type: &str, disposition: &str, content: Vec<u8>) -> Result<Response, ApiError> {
    let value = |text: &str| HeaderValue::from_str(text).map_err(ApiError::internal);
    let headers: [(HeaderName, HeaderValue); 5] = [
        (header::CONTENT_DISPOSITION, value(disposition)?),
        (header::CONTENT_TYPE, value(media_type)?),
        (header::X_CONTENT_TYPE_OPTIONS, value("nosniff")?),
        (header::CACHE_CONTROL, value("private, no-store")?),
        (
            header::CONTENT_SECURITY_POLICY,
            value("sandbox; default-src 'none'")?,
        ),
    ];
    Ok((headers, content).into_response())
}

/// Construir's rule: both permissions, and a conversation is only ever found by its owner.
async fn own_conversation(
    state: &AppState,
    access: &ProjectAccess,
    params: &HashMap<String, String>,
) -> Result<Uuid, ApiError> {
    access.require(Action::UseAgent)?;
    access.require(Action::EditDocument)?;
    let conversation = id(params, "conversation_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    sqlx::query_scalar(
        "SELECT id FROM agent_conversations
         WHERE org_id = $1 AND project_id = $2::uuid AND id = $3 AND owner_id = $4 AND origin = 'construir'",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(conversation)
    .bind(&access.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)
}

#[derive(sqlx::FromRow)]
struct Attachment {
    id: Uuid,
    name: String,
    media_type: String,
    bytes: i32,
    width: Option<i32>,
    height: Option<i32>,
    created_at: DateTime<Utc>,
    path: Option<String>,
    readable: bool,
}

async fn attachments(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    let conversation = own_conversation(&state, &access, &params).await?;
    let mut tx = state.tenant(&access.org_id).await?;
    let files: Vec<Attachment> = sqlx::query_as(
        "SELECT id, name, media_type, bytes, width, height, created_at, path,
                extracted_text IS NOT NULL AS readable
         FROM attachments WHERE org_id = $1 AND conversation_id = $2
         ORDER BY created_at, id",
    )
    .bind(&access.org_id)
    .bind(conversation)
    .fetch_all(&mut *tx)
    .await?;
    let files: Vec<Value> = files
        .into_iter()
        .map(|file| {
            json!({
                "id": file.id, "name": file.name, "type": file.media_type, "bytes": file.bytes,
                "width": file.width, "height": file.height, "createdAt": iso(file.created_at),
                "path": file.path, "readable": file.readable,
            })
        })
        .collect();
    Ok(Json(json!({ "attachments": files })))
}

async fn attachment_content(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Response, ApiError> {
    let conversation = own_conversation(&state, &access, &params).await?;
    let attachment = id(&params, "attachment_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    let (name, media_type, content): (String, String, Vec<u8>) = sqlx::query_as(
        "SELECT name, media_type, content FROM attachments
         WHERE org_id = $1 AND conversation_id = $2 AND id = $3",
    )
    .bind(&access.org_id)
    .bind(conversation)
    .bind(attachment)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    // Node writes the hex of those four in lower case; only `*` has a letter in it.
    let name = utf8_percent_encode(&name, FILE_NAME)
        .to_string()
        .replace("%2A", "%2a");
    download(
        &media_type,
        &format!("attachment; filename*=UTF-8''{name}"),
        content,
    )
}
