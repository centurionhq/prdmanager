//! Starting and forking a Construir conversation (`api/construir-conversations.ts`): no model is called.
//! Its turns stay in Node, which writes the drafts through its collaboration server.

use std::{collections::BTreeMap, sync::Arc};

use axum::{
    body::Bytes,
    extract::{Path, State},
    response::{IntoResponse, Response},
    Extension, Json,
};
use chrono::{DateTime, Utc};
use prdm_agent::ToolCall;
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::{types::Json as Stored, PgConnection};
use uuid::Uuid;

use super::{routes::limited, Shared};
use crate::{
    auth::ProjectAccess,
    designs::{is_uuid, serialize_iso},
    error::ApiError,
    permissions::Action,
    state::AppState,
};

/// Each person gets so many forks a day: nothing deletes conversations.
const FORKS_PER_DAY: i64 = 50;
const MAX_TITLE: usize = 200;

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Conversation {
    id: String,
    title: Option<String>,
    document_id: Option<String>,
    doc_id: Option<String>,
    forked_from_id: Option<String>,
    #[serde(serialize_with = "serialize_iso")]
    created_at: DateTime<Utc>,
    #[serde(serialize_with = "serialize_iso")]
    updated_at: DateTime<Utc>,
}

async fn answer(conn: &mut PgConnection, id: Uuid) -> Result<Json<Value>, ApiError> {
    let conversation: Conversation = sqlx::query_as(
        "SELECT c.id::text, c.title, c.document_id::text, d.doc_id, c.forked_from_id::text, c.created_at, \
         c.updated_at FROM agent_conversations c LEFT JOIN documents d ON d.id = c.document_id WHERE c.id = $1",
    )
    .bind(id)
    .fetch_one(conn)
    .await?;
    Ok(Json(json!({ "conversation": conversation })))
}

fn require(access: &ProjectAccess) -> Result<(), ApiError> {
    access.require(Action::UseAgent)?;
    access.require(Action::EditDocument)
}

/// A strict object: these keys and no other.
fn object(body: &[u8], keys: &[&str]) -> Result<Map<String, Value>, ApiError> {
    let value: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(body).map_err(|_| invalid_body())?
    };
    match value {
        Value::Object(object) if object.keys().all(|key| keys.contains(&key.as_str())) => {
            Ok(object)
        }
        _ => Err(invalid_body()),
    }
}

fn invalid_body() -> ApiError {
    ApiError::validation("invalid body")
}

/// An optional string of 1 to `max` UTF-16 units.
fn text<'a>(
    body: &'a Map<String, Value>,
    name: &str,
    max: usize,
) -> Result<Option<&'a str>, ApiError> {
    body.get(name).map_or(Ok(None), |value| {
        value
            .as_str()
            .filter(|text| !text.is_empty() && text.encode_utf16().count() <= max)
            .map(Some)
            .ok_or_else(invalid_body)
    })
}

/// The first `units` UTF-16 units, without splitting a character.
fn cut(text: &str, units: usize) -> String {
    let mut taken = 0;
    text.chars()
        .take_while(|c| {
            taken += c.len_utf16();
            taken <= units
        })
        .collect()
}

pub(super) async fn create(
    State(state): State<AppState>,
    access: ProjectAccess,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    require(&access)?;
    let body = object(&body, &["title", "docId"])?;
    let title = text(&body, "title", MAX_TITLE)?;
    if title.is_some_and(|title| title.chars().any(|c| c.is_ascii_control())) {
        return Err(invalid_body());
    }
    let doc_id = text(&body, "docId", 40)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let about: Option<(Uuid, String)> = match doc_id {
        None => None,
        Some(doc_id) => Some(
            sqlx::query_as(
                "SELECT id, title FROM documents WHERE org_id = $1 AND project_id = $2::uuid AND doc_id = $3",
            )
            .bind(&access.org_id)
            .bind(&access.project_id)
            .bind(doc_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| ApiError::not_found_because("no such document in this project"))?,
        ),
    };
    let title = title
        .map(str::to_owned)
        .or_else(|| about.as_ref().map(|(_, title)| cut(title, MAX_TITLE)));
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_conversations (org_id, project_id, owner_id, title, document_id, origin) \
         VALUES ($1, $2::uuid, $3, $4, $5, 'construir') RETURNING id",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(&access.user_id)
    .bind(title)
    .bind(about.map(|(id, _)| id))
    .fetch_one(&mut *tx)
    .await?;
    let answered = answer(&mut tx, id).await?;
    tx.commit().await?;
    Ok(answered)
}

#[derive(sqlx::FromRow)]
struct Message {
    id: Uuid,
    seq: i32,
    role: String,
    tool_calls: Option<Stored<Vec<ToolCall>>>,
    tool_call_id: Option<String>,
}

/// Every call of the unit has its result, and it has no result without its call.
fn whole(unit: &[Message]) -> bool {
    let Some((head, results)) = unit.split_first() else {
        return false;
    };
    let asked = head.tool_calls.as_ref().map_or(&[][..], |calls| &calls.0);
    head.role != "tool"
        && asked.len() == results.len()
        && asked.iter().all(|call| {
            results
                .iter()
                .any(|result| result.tool_call_id.as_deref() == Some(&call.id))
        })
}

/// What a fork keeps: up to the message `at`, never parting a tool call from its result (`forkHistory`).
fn kept(messages: &[Message], at: Uuid) -> Option<Vec<&Message>> {
    let at = messages.iter().position(|message| message.id == at)?;
    let mut kept = Vec::new();
    let mut start = 0;
    while start <= at {
        let results = messages[start + 1..]
            .iter()
            .take_while(|message| message.role == "tool")
            .count();
        let unit = &messages[start..=start + results];
        if whole(unit) {
            kept.extend(unit);
        }
        start += unit.len();
    }
    Some(kept)
}

pub(super) async fn fork(
    State(state): State<AppState>,
    Extension(shared): Extension<Arc<Shared>>,
    access: ProjectAccess,
    Path(params): Path<BTreeMap<String, String>>,
    body: Bytes,
) -> Result<Response, ApiError> {
    require(&access)?;
    let body = object(&body, &["messageId"])?;
    let message: Uuid = text(&body, "messageId", 36)?
        .filter(|id| is_uuid(id))
        .and_then(|id| id.parse().ok())
        .ok_or_else(invalid_body)?;
    let source: Uuid = params
        .get("conversation_id")
        .filter(|id| is_uuid(id))
        .and_then(|id| id.parse().ok())
        .ok_or_else(ApiError::not_found)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let (document, attached): (Option<Uuid>, Option<i32>) = sqlx::query_as(
        "SELECT document_id, document_attached_seq FROM agent_conversations WHERE id = $1 AND org_id = $2 \
         AND project_id = $3::uuid AND owner_id = $4 AND origin = 'construir'",
    )
    .bind(source)
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(&access.user_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if let Some(refusal) = limited(&shared, &access.user_id) {
        return Ok(refusal);
    }
    // One fork at a time per person, so parallel requests cannot pass the limit together.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("prdm:forks:{}", access.user_id))
        .execute(&mut *tx)
        .await?;
    let today: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM agent_conversations WHERE org_id = $1 AND owner_id = $2 \
         AND forked_from_id IS NOT NULL AND created_at > now() - interval '1 day'",
    )
    .bind(&access.org_id)
    .bind(&access.user_id)
    .fetch_one(&mut *tx)
    .await?;
    if today >= FORKS_PER_DAY {
        return Err(ApiError::rate_limited_because(
            "the daily number of forks is used up",
        ));
    }
    let messages: Vec<Message> = sqlx::query_as(
        "SELECT id, seq, role::text, tool_calls, tool_call_id FROM agent_messages \
         WHERE conversation_id = $1 ORDER BY seq",
    )
    .bind(source)
    .fetch_all(&mut *tx)
    .await?;
    let kept = kept(&messages, message).ok_or_else(ApiError::not_found)?;
    let Some(last) = kept.last() else {
        return Err(ApiError::conflict(
            "there is nothing complete to copy up to that message",
        ));
    };
    // The document is taken only from a cut written after it was attached.
    let document = document.filter(|_| attached.is_none_or(|at| last.seq > at));
    let attached = document.and(attached).map(|at| {
        let before = kept.iter().filter(|message| message.seq <= at).count();
        i32::try_from(before).unwrap_or(i32::MAX)
    });
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_conversations (org_id, project_id, owner_id, origin, title, document_id, \
         document_attached_seq, forked_from_id) \
         SELECT org_id, project_id, owner_id, origin, title, $2, $3, id FROM agent_conversations WHERE id = $1 \
         RETURNING id",
    )
    .bind(source)
    .bind(document)
    .bind(attached)
    .fetch_one(&mut *tx)
    .await?;
    // What the model is given back is copied; what was spent to produce it is not.
    let ids: Vec<Uuid> = kept.iter().map(|message| message.id).collect();
    sqlx::query(
        "INSERT INTO agent_messages (org_id, conversation_id, seq, role, content, tool_calls, tool_call_id, \
         tool_name, model, tool_ok, finish_reason, reasoning_content, created_at) \
         SELECT m.org_id, $1, k.seq::int, m.role, m.content, m.tool_calls, m.tool_call_id, m.tool_name, m.model, \
         m.tool_ok, m.finish_reason, m.reasoning_content, m.created_at \
         FROM unnest($2::uuid[]) WITH ORDINALITY AS k(id, seq) JOIN agent_messages m ON m.id = k.id",
    )
    .bind(id)
    .bind(ids)
    .execute(&mut *tx)
    .await?;
    let answered = answer(&mut tx, id).await?;
    tx.commit().await?;
    Ok(answered.into_response())
}
