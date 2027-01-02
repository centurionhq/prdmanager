//! Construir's conversations: each belongs to a project and to its owner, and only the owner finds it.

use std::collections::{BTreeMap, HashMap};

use axum::{
    extract::{Path, State},
    Json,
};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::{Postgres, Transaction};

use super::{
    cards::{CARD, DESIGN_EDIT, PLAN},
    require_construir,
};
use crate::{
    auth::ProjectAccess,
    designs::{is_uuid, serialize_iso},
    error::ApiError,
    query::Query,
    state::AppState,
};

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

#[derive(sqlx::FromRow)]
struct Stored {
    #[sqlx(flatten)]
    conversation: Conversation,
    plan: Option<Value>,
    card: Option<Value>,
}

/// The caller's conversations of Construir in the project.
const CONVERSATIONS: &str = "SELECT c.id::text, c.title, c.document_id::text, d.doc_id,
         c.forked_from_id::text, c.created_at, c.updated_at, c.plan, c.card
  FROM agent_conversations c
  LEFT JOIN documents d ON d.id = c.document_id AND d.org_id = c.org_id AND d.project_id = c.project_id
  WHERE c.org_id = $1 AND c.project_id = $2::uuid AND c.owner_id = $3 AND c.origin = 'construir'";

pub(super) async fn list(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    query.only(&["docId"])?;
    let doc_id = query.string("docId", 1, 40)?;
    let mut tx = state.tenant(&access.org_id).await?;
    // A document the project does not have matches no conversation.
    let sql = format!(
        "{CONVERSATIONS} AND ($4::text IS NULL OR d.doc_id = $4) ORDER BY c.updated_at DESC LIMIT 50"
    );
    let rows: Vec<Stored> = sqlx::query_as(&sql)
        .bind(&access.org_id)
        .bind(&access.project_id)
        .bind(&access.user_id)
        .bind(doc_id)
        .fetch_all(&mut *tx)
        .await?;
    let conversations: Vec<_> = rows.into_iter().map(|row| row.conversation).collect();
    Ok(Json(json!({ "conversations": conversations })))
}

/// The reasoning, token counts and model stay on the server.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: String,
    role: String,
    content: String,
    tool_calls: Option<Value>,
    tool_call_id: Option<String>,
    tool_name: Option<String>,
    tool_ok: Option<bool>,
    finish_reason: Option<String>,
    /// What the model call that wrote it spent; only an agent message has it.
    total_tokens: Option<i32>,
    #[serde(serialize_with = "serialize_iso")]
    created_at: DateTime<Utc>,
}

/// What a tool message says changed in a design: the third line of its fenced content is the result.
fn design_edit(message: &Message) -> Option<Value> {
    if message.role != "tool" || message.tool_ok != Some(true) {
        return None;
    }
    let result: Value = serde_json::from_str(message.content.split('\n').nth(2)?).ok()?;
    let mut edit = pick(&result, &["designId", "revision"]);
    let screens = |path: &str| json!([result[path]]);
    let mut put = |key: &str, value: Value| {
        edit.insert(key.to_owned(), value);
    };
    match message.tool_name.as_deref()? {
        "edit_design_element" => {
            put("screens", screens("path"));
            put("variables", json!([]));
            put("literals", json!([]));
            let element = pick(
                &result,
                &["path", "elementId", "version", "summary", "changes"],
            );
            put("element", element.into());
        }
        "set_design_tokens" => {
            if result["screensChanged"].as_f64() == Some(0.0) {
                return None;
            }
            for (key, from) in [
                ("screens", "screens"),
                ("variables", "variables"),
                ("literals", "literalsNotChanged"),
            ] {
                if let Some(value) = result.get(from) {
                    put(key, value.clone());
                }
            }
        }
        "edit_slides" => {
            if result["changed"] != Value::Bool(true) {
                return None;
            }
            put("screens", json!(["index.html"]));
            put("variables", json!([]));
            put("literals", json!([]));
            let mut slides = pick(&result, &["action", "lostComments"]);
            slides.extend(pick(&result["slide"], &["title", "number"]));
            put("slides", slides.into());
        }
        "edit_design_source" => {
            put("screens", screens("path"));
            put("variables", json!([]));
            put("literals", json!([]));
            put("source", pick(&result, &["path", "summary"]).into());
        }
        _ => return None,
    }
    DESIGN_EDIT(&edit.into())
}

/// Those keys of `value` that it has.
fn pick(value: &Value, keys: &[&str]) -> Map<String, Value> {
    keys.iter()
        .filter_map(|key| Some(((*key).to_owned(), value.get(key)?.clone())))
        .collect()
}

#[derive(sqlx::FromRow)]
pub(crate) struct EditRow {
    pub(crate) id: String,
    pub(crate) document_id: String,
    pub(crate) doc_id: Option<String>,
    text_before: Option<String>,
    text_after: Option<String>,
    pub(crate) summary: Option<String>,
    fields: Option<Value>,
    pub(crate) created_at: DateTime<Utc>,
    pub(crate) undone_at: Option<DateTime<Utc>>,
}

/// The keys of a `jsonb` object in the order Postgres keeps them, which is the order Node reads.
fn jsonb_entries(object: &Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut entries: Vec<_> = object.iter().collect();
    entries.sort_by_key(|(key, _)| (key.len(), *key));
    entries
}

/// `JSON.stringify` of a value read from a `jsonb`.
fn stringify(value: &Value) -> String {
    match value {
        Value::Array(items) => {
            let items: Vec<_> = items.iter().map(stringify).collect();
            format!("[{}]", items.join(","))
        }
        Value::Object(object) => {
            let entries: Vec<_> = jsonb_entries(object)
                .into_iter()
                .map(|(key, value)| format!("{}:{}", Value::from(key.as_str()), stringify(value)))
                .collect();
            format!("{{{}}}", entries.join(","))
        }
        other => other.to_string(),
    }
}

/// One edit as the API shows it, from the rows one call of the agent wrote.
pub(crate) fn document_edit(mut rows: Vec<&EditRow>) -> Value {
    rows.sort_by(|a, b| a.id.cmp(&b.id));
    // Each field once, where it first appeared, with what was last said of it.
    let mut fields: Vec<(&String, &Value)> = Vec::new();
    for object in rows
        .iter()
        .filter_map(|row| row.fields.as_ref()?.as_object())
    {
        for (key, change) in jsonb_entries(object) {
            match fields.iter_mut().find(|(known, _)| *known == key) {
                Some(entry) => entry.1 = change,
                None => fields.push((key, change)),
            }
        }
    }
    let side = |name: &str, text: fn(&EditRow) -> Option<&String>| {
        let mut parts: Vec<String> = rows
            .iter()
            .filter(|row| row.fields.is_none())
            .map(|row| text(row).cloned().unwrap_or_default())
            .collect();
        if !fields.is_empty() {
            let lines: Vec<String> = fields
                .iter()
                .map(|(key, change)| {
                    let value = change.get(name).map_or_default(stringify);
                    format!("{key}: {value}")
                })
                .collect();
            parts.push(lines.join("\n"));
        }
        parts.join("\n")
    };
    let first = rows.first();
    let mut edit = json!({
        "id": first.map(|row| &row.id),
        "docId": first.and_then(|row| row.doc_id.as_deref()).unwrap_or_default(),
        "summary": first.and_then(|row| row.summary.as_deref()).unwrap_or_default(),
        "before": side("before", |row| row.text_before.as_ref()),
        "after": side("after", |row| row.text_after.as_ref()),
        "undone": rows.iter().all(|row| row.undone_at.is_some()),
    });
    if !fields.is_empty() {
        edit["changedFields"] = fields.iter().map(|(key, _)| key.as_str()).collect();
    }
    edit
}

/// One per call, in the order the calls come: the rows of a call share their transaction's time.
async fn document_edits(
    tx: &mut Transaction<'static, Postgres>,
    access: &ProjectAccess,
    conversation_id: &str,
) -> Result<Vec<Value>, ApiError> {
    let rows: Vec<EditRow> = sqlx::query_as(
        "SELECT e.id::text, e.document_id::text, d.doc_id, e.text_before, e.text_after, e.summary,
                e.fields, e.created_at, e.undone_at
         FROM agent_document_edits e
         LEFT JOIN documents d
           ON d.id = e.document_id AND d.org_id = e.org_id AND d.project_id = $3::uuid
         WHERE e.org_id = $1 AND e.conversation_id = $2::uuid
         ORDER BY e.created_at",
    )
    .bind(&access.org_id)
    .bind(conversation_id)
    .bind(&access.project_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut order = Vec::new();
    let mut calls: HashMap<_, Vec<&EditRow>> = HashMap::new();
    for row in &rows {
        let key = (
            &row.document_id,
            row.created_at.timestamp_millis(),
            &row.summary,
        );
        let call = calls.entry(key).or_default();
        if call.is_empty() {
            order.push(key);
        }
        call.push(row);
    }
    Ok(order
        .into_iter()
        .filter_map(|key| calls.remove(&key))
        .map(document_edit)
        .collect())
}

pub(super) async fn detail(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Path<BTreeMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    let id = params
        .get("conversation_id")
        .filter(|id| is_uuid(id))
        .ok_or_else(ApiError::not_found)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let found: Stored = sqlx::query_as(&format!("{CONVERSATIONS} AND c.id = $4::uuid"))
        .bind(&access.org_id)
        .bind(&access.project_id)
        .bind(&access.user_id)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let messages: Vec<Message> = sqlx::query_as(
        "SELECT id::text, role::text AS role, content, tool_calls, tool_call_id, tool_name, tool_ok,
                finish_reason, total_tokens, created_at
         FROM agent_messages WHERE org_id = $1 AND conversation_id = $2::uuid ORDER BY seq",
    )
    .bind(&access.org_id)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let design_edits: Vec<Value> = messages.iter().filter_map(design_edit).collect();
    let edits = document_edits(&mut tx, &access, id).await?;
    Ok(Json(json!({
        "conversation": found.conversation,
        "messages": messages,
        "designEdits": design_edits,
        "plan": found.plan.as_ref().and_then(&*PLAN),
        "card": found.card.as_ref().and_then(&*CARD),
        "edits": edits,
    })))
}
