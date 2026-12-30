//! Attaching a file to a conversation of Construir, the picture of a marked screen and taking a file off
//! (`api/attachments.ts`). The list and the download are in [`crate::files`].

mod capture;
mod file_type;

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, FromRequest, Multipart, Path, Request, State},
    http::StatusCode,
    routing::{delete, post},
    Extension, Json, Router,
};
use chrono::{DateTime, SecondsFormat, Utc};
use prdm_export::{
    render::{Draw, RenderError, Renderer},
    Cancel,
};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::ProjectAccess, design::source, error::ApiError, permissions::Action, state::AppState,
};

const BASE: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/construir/conversations/{conversation_id}/attachments";
const MAX_PER_CONVERSATION: i64 = 20;
const MAX_BYTES_PER_CONVERSATION: i64 = 40 * 1024 * 1024;
const MAX_BYTES_PER_ORG: i64 = 500 * 1024 * 1024;
/// At once per organization: each holds its file in memory and may wait on the one isolated process.
const MAX_UPLOADS_AT_ONCE: usize = 2;
/// What the file takes of the body besides its content.
const ENVELOPE: usize = 64 * 1024;
/// A body still arriving after this is given up: it holds one of the organization's two places.
const BODY_TIMEOUT: Duration = Duration::from_secs(120);
const TOO_LARGE: &str = "the file is larger than its type allows";
const CONVERSATION_FULL: &str = "this conversation already holds as many files or bytes as it may";

type Params = Path<BTreeMap<String, String>>;

struct Uploads {
    renderer: Arc<Renderer>,
    running: Mutex<HashMap<String, usize>>,
}

/// One of the places of an organization, given back when dropped.
struct Slot {
    uploads: Arc<Uploads>,
    org: String,
}

impl Uploads {
    fn slot(self: &Arc<Self>, org: &str) -> Result<Slot, ApiError> {
        let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        let open = running.entry(org.to_owned()).or_default();
        if *open >= MAX_UPLOADS_AT_ONCE {
            return Err(ApiError::rate_limited_because(
                "this organization is already uploading as much as it may at once",
            ));
        }
        *open += 1;
        Ok(Slot {
            uploads: self.clone(),
            org: org.to_owned(),
        })
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut running = self
            .uploads
            .running
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(open) = running.get_mut(&self.org) {
            *open -= 1;
            if *open == 0 {
                running.remove(&self.org);
            }
        }
    }
}

pub(super) fn router(renderer: Arc<Renderer>) -> Router<AppState> {
    let uploads = Arc::new(Uploads {
        renderer,
        running: Mutex::default(),
    });
    Router::new()
        .route(
            BASE,
            post(upload).layer(DefaultBodyLimit::max(file_type::MAX_BYTES + ENVELOPE)),
        )
        .route(&format!("{BASE}/captures"), post(captures))
        .route(&format!("{BASE}/{{attachment_id}}"), delete(remove))
        .layer(Extension(uploads))
}

fn param<'a>(params: &'a BTreeMap<String, String>, name: &str) -> Result<&'a str, ApiError> {
    params
        .get(name)
        .map(String::as_str)
        .ok_or_else(ApiError::not_found)
}

fn uuid(value: &str) -> Result<Uuid, ApiError> {
    Uuid::try_parse(value)
        .ok()
        .filter(|_| value.len() == 36)
        .ok_or_else(ApiError::not_found)
}

/// Both permissions of Construir, and a conversation that is the person's own.
async fn owned(
    state: &AppState,
    access: &ProjectAccess,
    params: &BTreeMap<String, String>,
) -> Result<Uuid, ApiError> {
    access.require(Action::UseAgent)?;
    access.require(Action::EditDocument)?;
    let conversation = uuid(param(params, "conversation_id")?)?;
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

struct NewFile<'a> {
    name: String,
    media_type: &'a str,
    content: &'a [u8],
    width: Option<i64>,
    height: Option<i64>,
    text: Option<String>,
    /// Of an image, what the path a design names it by is made of.
    asset: Option<(String, &'a str)>,
}

fn full() -> ApiError {
    ApiError::conflict(CONVERSATION_FULL)
}

fn holds(count: i64, bytes: i64, more: i64) -> bool {
    count < MAX_PER_CONVERSATION && bytes + more <= MAX_BYTES_PER_CONVERSATION
}

/// How many files the conversation holds and their bytes.
const HELD: &str = "SELECT count(*), coalesce(sum(bytes), 0)::bigint FROM attachments
    WHERE org_id = $1 AND conversation_id = $2";

/// The caps are checked and the file written under the lock Node takes, so uploads at once, on either
/// server, cannot pass them together.
async fn add(
    state: &AppState,
    access: &ProjectAccess,
    conversation: Uuid,
    file: NewFile<'_>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let size = i64::try_from(file.content.len()).map_err(ApiError::internal)?;
    let column = |value: Option<i64>| value.map(i32::try_from).transpose();
    let width = column(file.width).map_err(ApiError::internal)?;
    let height = column(file.height).map_err(ApiError::internal)?;
    let mut tx = state.tenant(&access.org_id).await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("prdm:attachments:{}", access.org_id))
        .execute(&mut *tx)
        .await?;
    let (count, bytes): (i64, i64) = sqlx::query_as(HELD)
        .bind(&access.org_id)
        .bind(conversation)
        .fetch_one(&mut *tx)
        .await?;
    if !holds(count, bytes, size) {
        return Err(full());
    }
    let org_bytes: i64 = sqlx::query_scalar(
        "SELECT coalesce(sum(bytes), 0)::bigint FROM attachments WHERE org_id = $1",
    )
    .bind(&access.org_id)
    .fetch_one(&mut *tx)
    .await?;
    if org_bytes + size > MAX_BYTES_PER_ORG {
        return Err(ApiError::conflict(
            "this organization already holds as many attached bytes as it may",
        ));
    }
    let path = match &file.asset {
        None => None,
        Some((stem, extension)) => {
            let taken: HashSet<String> = sqlx::query_scalar(
                "SELECT path FROM attachments WHERE org_id = $1 AND conversation_id = $2 AND path IS NOT NULL",
            )
            .bind(&access.org_id)
            .bind(conversation)
            .fetch_all(&mut *tx)
            .await?
            .into_iter()
            .collect();
            // Fewer are taken than the conversation may hold.
            (1..=MAX_PER_CONVERSATION)
                .map(|number| match number {
                    1 => format!("assets/{stem}.{extension}"),
                    _ => format!("assets/{stem}-{number}.{extension}"),
                })
                .find(|path| !taken.contains(path))
        }
    };
    let (id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO attachments
           (org_id, conversation_id, uploaded_by, name, media_type, bytes, content, width, height, extracted_text, path)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, created_at",
    )
    .bind(&access.org_id)
    .bind(conversation)
    .bind(&access.user_id)
    .bind(&file.name)
    .bind(file.media_type)
    .bind(i32::try_from(size).map_err(ApiError::internal)?)
    .bind(file.content)
    .bind(width)
    .bind(height)
    .bind(&file.text)
    .bind(&path)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "attachment": {
            "id": id, "name": file.name, "type": file.media_type, "bytes": size,
            "width": width, "height": height,
            "createdAt": created_at.to_rfc3339_opts(SecondsFormat::Millis, true),
            "path": path, "readable": file.text.is_some(),
        }})),
    ))
}

/// The one file of the request, in its `file` field.
async fn read_upload(request: Request) -> Result<(String, Vec<u8>), ApiError> {
    let unreadable = |_| ApiError::validation("the upload could not be read");
    let mut form = Multipart::from_request(request, &())
        .await
        .map_err(|_| ApiError::validation("send one file as multipart/form-data"))?;
    let wrong_field = || ApiError::validation("send one file in the \"file\" field");
    let mut part = form
        .next_field()
        .await
        .map_err(unreadable)?
        .ok_or_else(wrong_field)?;
    let Some(name) = part.file_name().map(file_type::safe_name) else {
        return Err(ApiError::validation("the upload could not be read"));
    };
    if part.name() != Some("file") {
        return Err(wrong_field());
    }
    let mut content = Vec::new();
    while let Some(chunk) = part.chunk().await.map_err(unreadable)? {
        if content.len() + chunk.len() > file_type::MAX_BYTES {
            return Err(ApiError::payload_too_large(TOO_LARGE));
        }
        content.extend_from_slice(&chunk);
    }
    Ok((name, content))
}

/// What the model may read of a PDF: its text is taken out in the isolated process, or not at all.
async fn pdf_text(renderer: Arc<Renderer>, content: Vec<u8>) -> Option<String> {
    let read = tokio::task::spawn_blocking(move || renderer.pdf_text(&content, &Cancel::new()))
        .await
        .ok()?
        .ok()?;
    // Postgres takes no NUL in text.
    (!read.text.trim().is_empty()).then(|| read.text.replace('\0', ""))
}

async fn upload(
    State(state): State<AppState>,
    Extension(uploads): Extension<Arc<Uploads>>,
    access: ProjectAccess,
    Path(params): Params,
    request: Request,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let conversation = owned(&state, &access, &params).await?;
    let _slot = uploads.slot(&access.org_id)?;
    let (name, content) = tokio::time::timeout(BODY_TIMEOUT, read_upload(request))
        .await
        .map_err(|_| ApiError::request_timeout())??;
    let file = file_type::detect(&content).map_err(|refused| match refused {
        file_type::Refused::TooLarge => ApiError::payload_too_large(TOO_LARGE),
        file_type::Refused::Unknown => ApiError::validation("this kind of file cannot be attached"),
    })?;
    if file.content.len() > file.max_bytes() {
        return Err(ApiError::payload_too_large(TOO_LARGE));
    }
    // Asked before anything is spent on the file; `add` asks again, under its lock.
    let mut tx = state.tenant(&access.org_id).await?;
    let (count, bytes): (i64, i64) = sqlx::query_as(HELD)
        .bind(&access.org_id)
        .bind(conversation)
        .fetch_one(&mut *tx)
        .await?;
    drop(tx);
    let size = i64::try_from(file.content.len()).map_err(ApiError::internal)?;
    if !holds(count, bytes, size) {
        return Err(full());
    }
    let text = if file.is_text() {
        Some(String::from_utf8_lossy(&file.content).into_owned())
    } else if file.media_type == "application/pdf" {
        pdf_text(uploads.renderer.clone(), file.content.to_vec()).await
    } else {
        None
    };
    let asset = file
        .extension()
        .map(|extension| (file_type::asset_stem(&name), extension));
    let new = NewFile {
        name,
        media_type: file.media_type,
        content: &file.content,
        width: file.width,
        height: file.height,
        text,
        asset,
    };
    add(&state, &access, conversation, new).await
}

async fn captures(
    State(state): State<AppState>,
    Extension(uploads): Extension<Arc<Uploads>>,
    access: ProjectAccess,
    Path(params): Params,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let conversation = owned(&state, &access, &params).await?;
    let invalid = || ApiError::validation("invalid request");
    let capture: capture::Capture = serde_json::from_slice(&body).map_err(|_| invalid())?;
    let design = capture.check().ok_or_else(invalid)?;
    let _slot = uploads.slot(&access.org_id)?;
    let found = source::load(state.pool(), &access.org_id, design)
        .await?
        .filter(|found| found.project.to_string() == access.project_id)
        .ok_or_else(ApiError::not_found)?;
    let undrawable = |_| ApiError::validation("that screen cannot be drawn");
    let deck = found.design.deck;
    let screen = prdm_export::standalone(&found.design, &capture.path, deck).map_err(undrawable)?;
    let html = capture::annotated(screen, deck, &capture).map_err(undrawable)?;
    let (width, height) = capture.size();
    let renderer = uploads.renderer.clone();
    let drawn: Result<Vec<u8>, RenderError> =
        tokio::task::spawn_blocking(move || renderer.png(&html, width, height, &Cancel::new()))
            .await
            .map_err(ApiError::internal)?;
    let content = drawn.map_err(|error| {
        tracing::warn!(reason = error.code(), "a marked screen could not be drawn");
        ApiError::conflict("this server could not draw the screen in isolation")
    })?;
    if content.len() > file_type::MAX_IMAGE_BYTES {
        return Err(ApiError::payload_too_large(TOO_LARGE));
    }
    let new = NewFile {
        name: file_type::safe_name(&capture.name()),
        media_type: "image/png",
        content: &content,
        width: Some(width.into()),
        height: Some(height.into()),
        text: None,
        // No path: it is not a resource a design can embed.
        asset: None,
    };
    add(&state, &access, conversation, new).await
}

async fn remove(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<StatusCode, ApiError> {
    let conversation = owned(&state, &access, &params).await?;
    let attachment = uuid(param(&params, "attachment_id")?)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let removed = sqlx::query(
        "DELETE FROM attachments WHERE org_id = $1 AND conversation_id = $2 AND id = $3",
    )
    .bind(&access.org_id)
    .bind(conversation)
    .bind(attachment)
    .execute(&mut *tx)
    .await?;
    if removed.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
