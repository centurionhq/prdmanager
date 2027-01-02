//! What the chat knows of the documents that are not published (SDD-192): the graph and its search hold
//! only the published ones, so the rest are read from the documents, within the project. The caller has
//! checked that the person may see it.

use serde_json::{json, Value};

use crate::{auth::ProjectAccess, state::AppState, store::documents};

/// The most recently changed are listed, and the rest counted.
const MAX_LISTED: i64 = 100;

/// Id, kind, title and state of every document that is not published.
pub(super) async fn list(state: &AppState, access: &ProjectAccess) -> Result<Value, sqlx::Error> {
    let mut tx = crate::store::tenant(state.pool(), &access.org_id).await?;
    let rows: Vec<(String, String, String, String, i64)> = sqlx::query_as(
        "SELECT doc_id, kind::text, title, workflow_state::text, count(*) OVER () FROM documents \
         WHERE org_id = $1 AND project_id = $2::uuid AND workflow_state <> 'published' \
         ORDER BY updated_at DESC, doc_id LIMIT $3",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(MAX_LISTED)
    .fetch_all(&mut *tx)
    .await?;
    let total = rows.first().map_or(0, |row| row.4);
    let listed: Vec<Value> = rows
        .into_iter()
        .map(|(id, kind, title, state, _)| {
            json!({ "id": id, "kind": kind, "title": title, "workflowState": state })
        })
        .collect();
    Ok(json!({ "documents": listed, "total": total }))
}

/// A document of the project the graph does not hold.
pub(super) async fn find(
    state: &AppState,
    access: &ProjectAccess,
    doc_id: &str,
) -> Result<Option<documents::Document>, sqlx::Error> {
    let Ok(project) = access.project_id.parse() else {
        return Ok(None);
    };
    let mut tx = crate::store::tenant(state.pool(), &access.org_id).await?;
    documents::find(&mut tx, project, doc_id).await
}

/// What `get_node` says of it: that it exists, and in which state.
pub(super) fn node(document: &documents::Document) -> Value {
    let published = document.workflow_state == "published";
    json!({
        "found": true,
        "published": published,
        "workflowState": document.workflow_state,
        "node": {
            "id": document.doc_id,
            "kind": document.kind,
            "title": document.title,
            "status": document.workflow_state,
        },
        "links": [],
    })
}
