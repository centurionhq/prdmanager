//! Comment threads anchored on the body (`api/documents-comments.ts`, `doc-comments-repository.ts` and
//! `rate-limit/comment-rate-limits.ts`).

use std::{
    sync::{LazyLock, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{live, object, param, uuid_param, Doc, Params};
use crate::{
    auth::{ProjectAccess, Windows},
    error::ApiError,
    permissions::{can, Action},
    state::AppState,
};

const EVENT: &str = r#"{"type":"comment:updated"}"#;
/// `DOC_COMMENT_BODY_MAX_LENGTH`.
const BODY_MAX: usize = 10 * 1024;

const WINDOW: Duration = Duration::from_secs(60);
const PER_USER: u32 = 20;
const PER_DOCUMENT: u32 = 60;

type Limits = (Windows<String>, Windows<Uuid>);
static LIMITS: LazyLock<Mutex<Limits>> = LazyLock::new(Mutex::default);

/// Counts one write of comments; past the limit of the user or of the document, its 429.
fn limited(doc: &Doc) -> Result<(), Response> {
    let now = Instant::now();
    let mut limits = LIMITS.lock().unwrap_or_else(PoisonError::into_inner);
    let (users, documents) = &mut *limits;
    let user = doc.access.user_id.clone();
    let wait = if !users.count(user.clone(), now, PER_USER, WINDOW) {
        users.seconds_left(&user, now, WINDOW)
    } else if !documents.count(doc.row.id, now, PER_DOCUMENT, WINDOW) {
        documents.seconds_left(&doc.row.id, now, WINDOW)
    } else {
        return Ok(());
    };
    let retry = [(header::RETRY_AFTER, wait.to_string())];
    Err((retry, ApiError::rate_limited()).into_response())
}

#[derive(sqlx::FromRow)]
struct Thread {
    id: Uuid,
    document_id: Uuid,
    anchor_start: Vec<u8>,
    anchor_end: Vec<u8>,
    status: String,
    created_by: String,
    resolved_by: Option<String>,
    resolved_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
struct Comment {
    id: Uuid,
    thread_id: Uuid,
    author_id: String,
    body: String,
    created_at: DateTime<Utc>,
    edited_at: Option<DateTime<Utc>>,
    deleted_at: Option<DateTime<Utc>>,
}

const THREAD: &str =
    "id, document_id, anchor_start, anchor_end, status::text AS status, created_by, \
     resolved_by, resolved_at, created_at";
const COMMENT: &str = "id, thread_id, author_id, body, created_at, edited_at, deleted_at";

fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn comment_summary(comment: &Comment) -> Value {
    json!({
        "id": comment.id,
        "authorId": comment.author_id,
        "body": comment.deleted_at.is_none().then_some(&comment.body),
        "createdAt": iso(comment.created_at),
        "editedAt": comment.edited_at.map(iso),
        "deletedAt": comment.deleted_at.map(iso),
    })
}

fn thread_summary(thread: &Thread, comments: &[Comment], quoted: &Value) -> Value {
    let comments: Vec<_> = comments
        .iter()
        .filter(|comment| comment.thread_id == thread.id)
        .map(comment_summary)
        .collect();
    json!({
        "id": thread.id,
        "documentId": thread.document_id,
        "quotedText": quoted,
        "anchorStart": STANDARD.encode(&thread.anchor_start),
        "anchorEnd": STANDARD.encode(&thread.anchor_end),
        "status": thread.status,
        "createdBy": thread.created_by,
        "resolvedBy": thread.resolved_by,
        "resolvedAt": thread.resolved_at.map(iso),
        "createdAt": iso(thread.created_at),
        "comments": comments,
    })
}

/// What each anchor covers now, `null` where it covers nothing.
async fn quotes(doc: &Doc, threads: &[Thread]) -> Result<Vec<Value>, ApiError> {
    let mut quoted = if threads.is_empty() || !doc.has_history().await? {
        Vec::new()
    } else {
        let anchors: Vec<_> = threads
            .iter()
            .map(|thread| {
                json!({
                    "start": STANDARD.encode(&thread.anchor_start),
                    "end": STANDARD.encode(&thread.anchor_end),
                })
            })
            .collect();
        let mut answer = doc.ask(json!({"op": "quotes", "anchors": anchors})).await?;
        match answer["quoted"].take() {
            Value::Array(quoted) => quoted,
            _ => Vec::new(),
        }
    };
    quoted.resize(threads.len(), Value::Null);
    Ok(quoted)
}

async fn comments_of(doc: &Doc, threads: &[Uuid]) -> Result<Vec<Comment>, ApiError> {
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql =
        format!("SELECT {COMMENT} FROM doc_comments WHERE thread_id = ANY($1) ORDER BY created_at");
    Ok(sqlx::query_as(&sql)
        .bind(threads)
        .fetch_all(&mut *tx)
        .await?)
}

fn notify(doc: &Doc) -> Result<(), ApiError> {
    live(&doc.state)?.broadcast(doc.row.id, EVENT);
    Ok(())
}

pub(super) async fn list(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql = format!(
        "SELECT {THREAD} FROM doc_comment_threads WHERE document_id = $1 ORDER BY created_at"
    );
    let threads: Vec<Thread> = sqlx::query_as(&sql)
        .bind(doc.row.id)
        .fetch_all(&mut *tx)
        .await?;
    drop(tx);
    let ids: Vec<Uuid> = threads.iter().map(|thread| thread.id).collect();
    let comments = comments_of(&doc, &ids).await?;
    let quoted = quotes(&doc, &threads).await?;
    let threads: Vec<_> = threads
        .iter()
        .zip(&quoted)
        .map(|(thread, quoted)| thread_summary(thread, &comments, quoted))
        .collect();
    Ok(Json(json!({ "threads": threads })))
}

/// `commentBodySchema`: 1 to 10 KB and no control characters but tabs and line breaks.
fn comment_body(value: Option<&Value>) -> Option<String> {
    let body = value?.as_str()?;
    let control = |c: char| matches!(c, '\u{1}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}');
    ((1..=BODY_MAX).contains(&body.encode_utf16().count()) && !body.contains(control))
        .then(|| body.to_owned())
}

/// A whole number from 0, however it is written.
fn offset(value: Option<&Value>) -> Option<u64> {
    let number = value?.as_f64()?;
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    (number.fract() == 0.0 && (0.0..=9e15).contains(&number)).then_some(number as u64)
}

pub(super) async fn create(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
    body: Bytes,
) -> Result<Response, ApiError> {
    access.require(Action::Comment)?;
    let body = object(&body)?;
    let (Some(start), Some(end), Some(text)) = (
        offset(body.get("startIndex")),
        offset(body.get("endIndex")),
        comment_body(body.get("body")),
    ) else {
        return Err(ApiError::validation("invalid body"));
    };
    if end <= start {
        return Err(ApiError::validation(
            "endIndex must be greater than startIndex",
        ));
    }
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    if let Err(refused) = limited(&doc) {
        return Ok(refused);
    }
    let beyond = || ApiError::validation("endIndex is beyond the end of the document body");
    let (Ok(start), Ok(end)) = (u32::try_from(start), u32::try_from(end)) else {
        return Err(beyond());
    };
    if !doc.has_history().await? {
        return Err(beyond());
    }
    let anchor = doc
        .ask(json!({"op": "anchor", "startIndex": start, "endIndex": end}))
        .await?;
    if anchor["beyondEnd"] == true {
        return Err(beyond());
    }
    let decode = |key: &str| {
        STANDARD
            .decode(anchor[key].as_str().unwrap_or_default())
            .map_err(ApiError::internal)
    };
    let (anchor_start, anchor_end) = (decode("start")?, decode("end")?);
    let quoted = anchor["quotedText"].clone();

    let user = &doc.access.user_id;
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql = format!(
        "INSERT INTO doc_comment_threads (org_id, document_id, anchor_start, anchor_end, \
         quoted_text, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING {THREAD}"
    );
    let thread: Thread = sqlx::query_as(&sql)
        .bind(&doc.access.org_id)
        .bind(doc.row.id)
        .bind(anchor_start)
        .bind(anchor_end)
        .bind(quoted.as_str().unwrap_or_default())
        .bind(user)
        .fetch_one(&mut *tx)
        .await?;
    let sql = format!(
        "INSERT INTO doc_comments (org_id, thread_id, author_id, body) \
         VALUES ($1, $2, $3, $4) RETURNING {COMMENT}"
    );
    let comment: Comment = sqlx::query_as(&sql)
        .bind(&doc.access.org_id)
        .bind(thread.id)
        .bind(user)
        .bind(&text)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    notify(&doc)?;
    let summary = thread_summary(&thread, &[comment], &quoted);
    Ok(Json(json!({ "thread": summary })).into_response())
}

/// The thread of the path, if it is of this document.
async fn thread_of(doc: &Doc, params: &Params) -> Result<Thread, ApiError> {
    let id = uuid_param(params, "thread_id")?;
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql =
        format!("SELECT {THREAD} FROM doc_comment_threads WHERE id = $1 AND document_id = $2");
    sqlx::query_as(&sql)
        .bind(id)
        .bind(doc.row.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)
}

pub(super) async fn reply(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
    body: Bytes,
) -> Result<Response, ApiError> {
    access.require(Action::Comment)?;
    let text = comment_body(object(&body)?.get("body"))
        .ok_or_else(|| ApiError::validation("invalid body"))?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    let thread = thread_of(&doc, &params).await?;
    if let Err(refused) = limited(&doc) {
        return Ok(refused);
    }
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql = format!(
        "INSERT INTO doc_comments (org_id, thread_id, author_id, body) \
         VALUES ($1, $2, $3, $4) RETURNING {COMMENT}"
    );
    let comment: Comment = sqlx::query_as(&sql)
        .bind(&doc.access.org_id)
        .bind(thread.id)
        .bind(&doc.access.user_id)
        .bind(&text)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    notify(&doc)?;
    Ok(Json(json!({ "comment": comment_summary(&comment) })).into_response())
}

/// Resolves or reopens a thread.
async fn set_status(
    state: AppState,
    access: ProjectAccess,
    params: Params,
    resolved: bool,
) -> Result<Response, ApiError> {
    access.require(Action::Comment)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    let thread = thread_of(&doc, &params).await?;
    if let Err(refused) = limited(&doc) {
        return Ok(refused);
    }
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql = format!(
        "UPDATE doc_comment_threads SET \
         status = CASE WHEN $2 THEN 'resolved' ELSE 'open' END::doc_thread_status, \
         resolved_by = CASE WHEN $2 THEN $3 END, \
         resolved_at = CASE WHEN $2 THEN date_trunc('milliseconds', clock_timestamp()) END \
         WHERE id = $1 RETURNING {THREAD}"
    );
    let thread: Thread = sqlx::query_as(&sql)
        .bind(thread.id)
        .bind(resolved)
        .bind(&doc.access.user_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?;
    tx.commit().await?;
    let comments = comments_of(&doc, &[thread.id]).await?;
    let threads = [thread];
    let quoted = quotes(&doc, &threads).await?;
    notify(&doc)?;
    let summary = thread_summary(&threads[0], &comments, &quoted[0]);
    Ok(Json(json!({ "thread": summary })).into_response())
}

pub(super) async fn resolve(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Response, ApiError> {
    set_status(state, access, params, true).await
}

pub(super) async fn reopen(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Response, ApiError> {
    set_status(state, access, params, false).await
}

/// A soft delete: of one's own comment, or of anyone's for who may.
pub(super) async fn remove(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::Comment)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    let thread = thread_of(&doc, &params).await?;
    let id = uuid_param(&params, "comment_id")?;
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let found: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM doc_comments WHERE id = $1 AND thread_id = $2")
            .bind(id)
            .bind(thread.id)
            .fetch_optional(&mut *tx)
            .await?;
    found.ok_or_else(ApiError::not_found)?;
    let author = (!can(doc.access.role, Action::DeleteOthersComments))
        .then_some(doc.access.user_id.as_str());
    let sql = format!(
        "UPDATE doc_comments SET deleted_at = date_trunc('milliseconds', clock_timestamp()) \
         WHERE id = $1 AND deleted_at IS NULL AND ($2::text IS NULL OR author_id = $2) \
         RETURNING {COMMENT}"
    );
    let deleted: Comment = sqlx::query_as(&sql)
        .bind(id)
        .bind(author)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::forbidden)?;
    tx.commit().await?;
    notify(&doc)?;
    Ok(Json(json!({ "comment": comment_summary(&deleted) })))
}
