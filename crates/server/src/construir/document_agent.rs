//! The caller's own conversation with the agent about one document, as its editor panel restores it.

use std::collections::BTreeMap;

use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};

use crate::{
    auth::ProjectAccess,
    designs::{iso, serialize_iso},
    error::ApiError,
    permissions::Action,
    state::AppState,
};

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: String,
    role: String,
    content: String,
    tool_calls: Option<Value>,
    tool_call_id: Option<String>,
    tool_name: Option<String>,
    model: Option<String>,
    tool_ok: Option<bool>,
    finish_reason: Option<String>,
    #[serde(serialize_with = "serialize_iso")]
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Proposal {
    id: String,
    conversation_id: String,
    document_id: String,
    status: String,
    summary: String,
    edits: Value,
    fields_set: Option<Value>,
    fields_unset: Option<Value>,
    requested_by: String,
    responded_by: Option<String>,
    #[serde(skip)]
    responded: Option<DateTime<Utc>>,
    #[sqlx(skip)]
    responded_at: Option<String>,
    #[serde(serialize_with = "serialize_iso")]
    created_at: DateTime<Utc>,
}

pub(super) async fn conversation(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Path<BTreeMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::UseAgent)?;
    let doc_id = params.get("doc_id").ok_or_else(ApiError::not_found)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let document_id: String = sqlx::query_scalar(
        "SELECT id::text FROM documents WHERE org_id = $1 AND project_id = $2::uuid AND doc_id = $3",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(doc_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    // The oldest of the panel's: Construir's conversations about the document are not this one.
    let found: Option<String> = sqlx::query_scalar(
        "SELECT id::text FROM agent_conversations
         WHERE org_id = $1 AND document_id = $2::uuid AND owner_id = $3 AND origin = 'panel'
         ORDER BY created_at LIMIT 1",
    )
    .bind(&access.org_id)
    .bind(&document_id)
    .bind(&access.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(id) = found else {
        return Ok(Json(
            json!({ "conversationId": null, "messages": [], "proposals": [] }),
        ));
    };
    let messages: Vec<Message> = sqlx::query_as(
        "SELECT id::text, role::text AS role, content, tool_calls, tool_call_id, tool_name, model,
                tool_ok, finish_reason, created_at
         FROM agent_messages WHERE org_id = $1 AND conversation_id = $2::uuid ORDER BY seq",
    )
    .bind(&access.org_id)
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?;
    let mut proposals: Vec<Proposal> = sqlx::query_as(
        "SELECT id::text, conversation_id::text, document_id::text, status::text AS status, summary,
                edits, fields_set, fields_unset, requested_by, responded_by,
                responded_at AS responded, created_at
         FROM agent_proposals WHERE org_id = $1 AND conversation_id = $2::uuid
         ORDER BY created_at DESC",
    )
    .bind(&access.org_id)
    .bind(&id)
    .fetch_all(&mut *tx)
    .await?;
    for proposal in &mut proposals {
        proposal.responded_at = proposal.responded.map(iso);
    }
    Ok(Json(
        json!({ "conversationId": id, "messages": messages, "proposals": proposals }),
    ))
}
