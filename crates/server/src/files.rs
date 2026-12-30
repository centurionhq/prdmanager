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

use crate::{
    auth::ProjectAccess,
    error::ApiError,
    permissions::Action,
    query::{self, Query},
    state::AppState,
};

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
        .route(
            project!("/designs/{design_id}/exports/{job_id}/download"),
            get(export_download),
        )
        .route(project!("/designs/{design_id}/file"), get(design_file))
        .route(
            project!("/designs/{design_id}/revisions"),
            get(design_revisions),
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

/// A design of this project; anything else is not found.
async fn find_design(
    state: &AppState,
    access: &ProjectAccess,
    params: &HashMap<String, String>,
) -> Result<Uuid, ApiError> {
    access.require(Action::View)?;
    let design = id(params, "design_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    sqlx::query_scalar(
        "SELECT id FROM design_projects WHERE org_id = $1 AND project_id = $2::uuid AND id = $3",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(design)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)
}

async fn export_download(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Response, ApiError> {
    let design = find_design(&state, &access, &params).await?;
    let job = id(&params, "job_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    let (file_name, media_type, content): (String, String, Vec<u8>) = sqlx::query_as(
        "SELECT e.file_name, e.media_type, e.content FROM design_exports e
         JOIN agent_jobs j ON j.id = e.job_id AND j.org_id = e.org_id
         WHERE e.org_id = $1 AND j.id = $2 AND j.kind = 'export' AND j.design_id = $3
           AND e.expires_at > now()",
    )
    .bind(&access.org_id)
    .bind(job)
    .bind(design)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    // The name is one the server made: letters, digits, `-`, `_` and `.`.
    download(
        &media_type,
        &format!("attachment; filename=\"{file_name}\""),
        content,
    )
}

/// The content is data for the code view: only the preview origin ever renders it.
async fn design_file(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    let design = find_design(&state, &access, &params).await?;
    query.only(&["path"])?;
    let path = query.string("path", 1, 200)?.ok_or_else(query::invalid)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let (version, content): (i32, String) = sqlx::query_as(
        "SELECT version, content FROM design_files
         WHERE org_id = $1 AND design_id = $2 AND path = $3",
    )
    .bind(&access.org_id)
    .bind(design)
    .bind(path)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok(Json(
        json!({ "file": { "path": path, "version": version, "content": content } }),
    ))
}

#[derive(sqlx::FromRow)]
struct Revision {
    number: i32,
    origin: String,
    summary: String,
    created_by: String,
    created_at: DateTime<Utc>,
    files: Value,
}

async fn design_revisions(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    let design = find_design(&state, &access, &params).await?;
    let mut tx = state.tenant(&access.org_id).await?;
    // The designer's summary is what was asked of it, which belongs to the conversation: only its owner reads it.
    let owns_brief: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM design_projects d
         JOIN agent_conversations c ON c.id = d.conversation_id AND c.org_id = d.org_id
         WHERE d.org_id = $1 AND d.id = $2 AND c.owner_id = $3)",
    )
    .bind(&access.org_id)
    .bind(design)
    .bind(&access.user_id)
    .fetch_one(&mut *tx)
    .await?;
    let revisions: Vec<Revision> = sqlx::query_as(
        "SELECT number, origin::text AS origin, summary, created_by, created_at, files
         FROM design_revisions WHERE org_id = $1 AND design_id = $2 ORDER BY number DESC",
    )
    .bind(&access.org_id)
    .bind(design)
    .fetch_all(&mut *tx)
    .await?;
    let revisions: Vec<Value> = revisions
        .into_iter()
        .map(|revision| {
            let summary = if !owns_brief && revision.origin == "agent" {
                "Cambio del diseñador".to_owned()
            } else {
                revision.summary
            };
            json!({
                "number": revision.number, "origin": revision.origin, "summary": summary,
                "createdBy": revision.created_by, "createdAt": iso(revision.created_at),
                "files": revision.files,
            })
        })
        .collect();
    Ok(Json(json!({ "revisions": revisions })))
}
