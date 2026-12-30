//! Reads of the Construir screens (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].

pub(crate) mod cards;
pub(crate) mod conversations;
mod document_agent;
pub(crate) mod schema;
mod token_value;

use axum::{extract::State, routing::get, Json, Router};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};

use crate::{
    auth::ProjectAccess, designs::serialize_iso, error::ApiError, permissions::Action,
    state::AppState,
};

const CONSTRUIR: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/construir";

pub(crate) fn router() -> Router<AppState> {
    // As Node: the routes of the agent only exist where a model is configured.
    if std::env::var_os("DEEPSEEK_API_KEY").is_none_or(|key| key.is_empty()) {
        return Router::new();
    }
    Router::new()
        .route(&format!("{CONSTRUIR}/preferences"), get(preferences))
        .route(&format!("{CONSTRUIR}/metrics"), get(metrics))
        .route(
            &format!("{CONSTRUIR}/conversations"),
            get(conversations::list),
        )
        .route(
            &format!("{CONSTRUIR}/conversations/{{conversation_id}}"),
            get(conversations::detail),
        )
        .route(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/documents/{doc_id}/agent/conversation",
            get(document_agent::conversation),
        )
}

/// Every route of Construir takes both permissions.
fn require_construir(access: &ProjectAccess) -> Result<(), ApiError> {
    access.require(Action::UseAgent)?;
    access.require(Action::EditDocument)
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Preference {
    id: String,
    text: String,
    created_by_name: String,
    #[serde(serialize_with = "serialize_iso")]
    created_at: DateTime<Utc>,
}

async fn preferences(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let preferences: Vec<Preference> = sqlx::query_as(
        r#"SELECT p.id::text, p.text, u.name AS created_by_name, p.created_at
           FROM project_preferences p JOIN "user" u ON u.id = p.created_by
           WHERE p.org_id = $1 AND p.project_id = $2::uuid
           ORDER BY p.created_at, p.id"#,
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({ "preferences": preferences })))
}

/// `c` is every conversation of Construir in the project, `t` the tokens of each.
const CONVERSATION_TOKENS: &str = "WITH c AS (
    SELECT id, document_id, created_at FROM agent_conversations
    WHERE org_id = $1 AND project_id = $2::uuid AND origin = 'construir'),
  t AS (
    SELECT c.id, c.document_id, coalesce(sum(m.total_tokens), 0) AS tokens
    FROM c LEFT JOIN agent_messages m ON m.conversation_id = c.id GROUP BY c.id, c.document_id)";

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct DocumentMetrics {
    doc_id: String,
    kind: String,
    total_tokens: i32,
    changes: i32,
    changes_undone: i32,
    seconds_to_publish: Option<i32>,
}

/// `Math.round` of the average of the two in the middle when there is no single one.
fn median(mut values: Vec<i64>) -> Option<i64> {
    values.sort_unstable();
    let middle = values.len() / 2;
    let high = *values.get(middle)?;
    Some(if values.len() % 2 == 1 {
        high
    } else {
        (values[middle - 1] + high + 1).div_euclid(2)
    })
}

/// Counts only: it covers the conversations of every owner.
async fn metrics(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let totals =
        format!("{CONVERSATION_TOKENS} SELECT count(*)::int, coalesce(sum(tokens), 0)::int FROM t");
    let (conversations, total_tokens): (i32, i32) = sqlx::query_as(&totals)
        .bind(&access.org_id)
        .bind(&access.project_id)
        .fetch_one(&mut *tx)
        .await?;
    // A change is one call of the agent, however many rows it took: those share their transaction.
    let per_document = format!(
        "{CONVERSATION_TOKENS},
         e AS (
           SELECT document_id, count(*) AS changes, count(*) FILTER (WHERE undone) AS undone
           FROM (
             SELECT c.document_id, bool_and(e.undone_at IS NOT NULL) AS undone
             FROM c JOIN agent_document_edits e ON e.conversation_id = c.id
             GROUP BY c.document_id, c.id, e.created_at, e.summary
           ) calls
           GROUP BY document_id)
         SELECT d.doc_id, d.kind::text AS kind,
           (SELECT sum(t.tokens)::int FROM t WHERE t.document_id = d.id) AS total_tokens,
           coalesce(e.changes, 0)::int AS changes,
           coalesce(e.undone, 0)::int AS changes_undone,
           (SELECT greatest(0, extract(epoch FROM min(v.created_at)
                     - (SELECT min(c.created_at) FROM c WHERE c.document_id = d.id)))::int
              FROM document_versions v
              WHERE v.document_id = d.id AND v.reason = 'published' HAVING count(*) > 0) AS seconds_to_publish
         FROM documents d LEFT JOIN e ON e.document_id = d.id
         WHERE d.org_id = $1 AND d.project_id = $2::uuid AND d.id IN (SELECT document_id FROM c)
         ORDER BY d.doc_id"
    );
    let documents: Vec<DocumentMetrics> = sqlx::query_as(&per_document)
        .bind(&access.org_id)
        .bind(&access.project_id)
        .fetch_all(&mut *tx)
        .await?;
    let published: Vec<i64> = documents
        .iter()
        .filter_map(|document| document.seconds_to_publish.map(i64::from))
        .collect();
    Ok(Json(json!({
        "conversations": conversations,
        "draftsCreated": documents.len(),
        "draftsPublished": published.len(),
        "changes": documents.iter().map(|document| i64::from(document.changes)).sum::<i64>(),
        "changesUndone": documents.iter().map(|document| i64::from(document.changes_undone)).sum::<i64>(),
        "totalTokens": total_tokens,
        "medianSecondsToPublish": median(published),
        "documents": documents,
    })))
}
