//! Accepting and rejecting an agent proposal (`collab/accept-agent-proposal.ts`,
//! `reject-agent-proposal.ts`).

use axum::{extract::State, Json};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{detached, param, uuid_param, versions::capture, Doc, Params};
use crate::{auth::ProjectAccess, error::ApiError, permissions::Action, state::AppState};

#[derive(sqlx::FromRow)]
struct Proposal {
    id: Uuid,
    conversation_id: Uuid,
    document_id: Uuid,
    status: String,
    summary: String,
    edits: Value,
    fields_set: Option<Value>,
    fields_unset: Option<Value>,
    requested_by: String,
    responded_by: Option<String>,
    responded_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

const PROPOSAL: &str = "id, conversation_id, document_id, status::text AS status, summary, edits, \
     fields_set, fields_unset, requested_by, responded_by, responded_at, created_at";

fn summary(proposal: &Proposal) -> Value {
    let iso = |at: DateTime<Utc>| at.to_rfc3339_opts(SecondsFormat::Millis, true);
    json!({
        "id": proposal.id,
        "conversationId": proposal.conversation_id,
        "documentId": proposal.document_id,
        "status": proposal.status,
        "summary": proposal.summary,
        "edits": proposal.edits,
        "fieldsSet": proposal.fields_set,
        "fieldsUnset": proposal.fields_unset,
        "requestedBy": proposal.requested_by,
        "respondedBy": proposal.responded_by,
        "respondedAt": proposal.responded_at.map(iso),
        "createdAt": iso(proposal.created_at),
    })
}

/// The proposal of the path, still waiting for an answer.
async fn pending(doc: &Doc, params: &Params) -> Result<Proposal, ApiError> {
    let id = uuid_param(params, "proposal_id")?;
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql = format!("SELECT {PROPOSAL} FROM agent_proposals WHERE id = $1 AND document_id = $2");
    let proposal: Proposal = sqlx::query_as(&sql)
        .bind(id)
        .bind(doc.row.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?;
    if proposal.status != "pending" {
        return Err(decided());
    }
    Ok(proposal)
}

fn decided() -> ApiError {
    ApiError::conflict("this proposal has already been decided")
}

/// Answers a proposal if nobody has: of two requests at once, one gets the row.
async fn answer(doc: &Doc, id: Uuid, status: &str) -> Result<Option<Proposal>, ApiError> {
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let sql = format!(
        "UPDATE agent_proposals SET status = $2::agent_proposal_status, \
         responded_by = CASE WHEN $2 <> 'stale' THEN $3 END, \
         responded_at = CASE WHEN $2 <> 'stale' \
           THEN date_trunc('milliseconds', clock_timestamp()) END \
         WHERE id = $1 AND status = 'pending' RETURNING {PROPOSAL}"
    );
    let answered = sqlx::query_as(&sql)
        .bind(id)
        .bind(status)
        .bind(&doc.access.user_id)
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(answered)
}

/// Whether the proposal still applies, and with `apply`, whether it was applied.
async fn applies(doc: &Doc, proposal: &Proposal, apply: bool) -> Result<bool, ApiError> {
    // Nothing typed into an archived or generated document, by a person or an agent.
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let open: bool = sqlx::query_scalar(
        "SELECT origin <> 'generated' AND workflow_state <> 'archived' FROM documents WHERE id = $1",
    )
    .bind(doc.row.id)
    .fetch_one(&mut *tx)
    .await?;
    drop(tx);
    // In a document never written to no text is where an edit expects it.
    let edits = proposal
        .edits
        .as_array()
        .is_some_and(|edits| !edits.is_empty());
    if !open || (edits && !doc.has_history().await?) {
        return Ok(false);
    }
    let answer = doc
        .ask(json!({
            "op": "proposal",
            "proposal": {
                "edits": proposal.edits,
                "fieldsSet": proposal.fields_set,
                "fieldsUnset": proposal.fields_unset,
            },
            "onBehalfOf": doc.access.user_id,
            "apply": apply,
        }))
        .await?;
    Ok(answer["applied"] == true)
}

pub(super) async fn accept(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::AcceptAgentProposal)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    let proposal = pending(&doc, &params).await?;
    detached(async move {
        let outdated = json!({"status": "stale"});
        if !applies(&doc, &proposal, false).await? {
            answer(&doc, proposal.id, "stale").await?;
            return Ok(Json(outdated));
        }
        // Claimed before anything is written: the loser of a double click writes nothing.
        let claimed = answer(&doc, proposal.id, "accepted")
            .await?
            .ok_or_else(decided)?;
        if !applies(&doc, &claimed, true).await? {
            // Claimed here, so nobody else answers it: it goes back as stale.
            let mut tx = doc.state.tenant(&doc.access.org_id).await?;
            sqlx::query(
                "UPDATE agent_proposals SET status = 'stale', responded_by = NULL, \
                 responded_at = NULL WHERE id = $1",
            )
            .bind(claimed.id)
            .execute(&mut *tx)
            .await?;
            tx.commit().await?;
            return Ok(Json(outdated));
        }
        let version = capture(&doc, "agent_accept", None).await?;
        Ok(Json(json!({
            "status": "accepted",
            "proposal": summary(&claimed),
            "versionNo": version.map(|version| version.version_no),
        })))
    })
    .await
}

pub(super) async fn reject(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::AcceptAgentProposal)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    let proposal = pending(&doc, &params).await?;
    let rejected = answer(&doc, proposal.id, "rejected")
        .await?
        .ok_or_else(decided)?;
    Ok(Json(
        json!({"status": "rejected", "proposal": summary(&rejected)}),
    ))
}
