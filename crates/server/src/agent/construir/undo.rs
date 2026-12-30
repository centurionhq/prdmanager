//! Undoing one edit of the agent (`api/construir-undo.ts`): the whole `edit_draft` call, as the person's
//! own inverse edit, or a 409 without touching anything.

use std::sync::Arc;

use axum::{
    extract::{Path, State},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    conversation, document, frozen, require_construir, uuid_param, writable, Conversation, Params,
};
use crate::{
    agent::{routes, Shared},
    auth::ProjectAccess,
    construir::conversations::{document_edit, EditRow},
    error::ApiError,
    livedoc::{detached, versions, Doc},
    state::AppState,
};

pub(super) async fn undo(
    State(state): State<AppState>,
    Extension(shared): Extension<Arc<Shared>>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Response, ApiError> {
    require_construir(&access)?;
    if let Some(limited) = routes::limited(&shared, &access.user_id) {
        return Ok(limited);
    }
    let conversation = conversation(&state, &access, &params).await?;
    let edit = uuid_param(&params, "edit_id")?;
    let answer = detached(revert(state, access, conversation, edit)).await?;
    Ok(Json(answer).into_response())
}

async fn rows(
    state: &AppState,
    access: &ProjectAccess,
    conversation: Uuid,
) -> Result<Vec<EditRow>, ApiError> {
    let mut tx = state.tenant(&access.org_id).await?;
    Ok(sqlx::query_as(
        "SELECT e.id::text, e.document_id::text, d.doc_id, e.text_before, e.text_after, e.summary,
                e.fields, e.created_at, e.undone_at
         FROM agent_document_edits e
         LEFT JOIN documents d
           ON d.id = e.document_id AND d.org_id = e.org_id AND d.project_id = $3::uuid
         WHERE e.org_id = $1 AND e.conversation_id = $2
         ORDER BY e.created_at",
    )
    .bind(&access.org_id)
    .bind(conversation)
    .bind(&access.project_id)
    .fetch_all(&mut *tx)
    .await?)
}

/// Gives back the claim on rows that were not undone after all.
async fn release(state: &AppState, access: &ProjectAccess, ids: &[String]) -> Result<(), ApiError> {
    let mut tx = state.tenant(&access.org_id).await?;
    sqlx::query(
        "UPDATE agent_document_edits SET undone_at = NULL, undone_by = NULL \
         WHERE org_id = $1 AND id = ANY($2::uuid[])",
    )
    .bind(&access.org_id)
    .bind(ids)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn revert(
    state: AppState,
    access: ProjectAccess,
    conversation: Conversation,
    edit: Uuid,
) -> Result<Value, ApiError> {
    let all = rows(&state, &access, conversation.id).await?;
    let wanted = edit.to_string();
    let found = all
        .iter()
        .find(|row| row.id == wanted)
        .ok_or_else(ApiError::not_found)?;
    let id = Uuid::parse_str(&found.document_id).map_err(ApiError::internal)?;
    let editable = || async {
        let doc = document(&state, &access, id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        if writable(&doc) {
            Ok::<Doc, ApiError>(doc)
        } else {
            Err(frozen())
        }
    };
    editable().await?;

    let call = |row: &EditRow| {
        (
            row.document_id.clone(),
            row.created_at.timestamp_millis(),
            row.summary.clone(),
        )
    };
    let key = call(found);
    let pending: Vec<String> = all
        .iter()
        .filter(|row| call(row) == key && row.undone_at.is_none())
        .map(|row| row.id.clone())
        .collect();
    // Claimed first, so two clicks cannot both invert the same edit.
    let mut tx = state.tenant(&access.org_id).await?;
    let claimed: Vec<String> = sqlx::query_scalar(
        "UPDATE agent_document_edits SET undone_at = now(), undone_by = $3 \
         WHERE org_id = $1 AND id = ANY($2::uuid[]) AND undone_at IS NULL RETURNING id::text",
    )
    .bind(&access.org_id)
    .bind(&pending)
    .bind(&access.user_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    if pending.is_empty() || claimed.len() != pending.len() {
        release(&state, &access, &claimed).await?;
        return Err(ApiError::conflict("this edit was already undone"));
    }

    let reverted = async {
        // Checked again right before writing: it may have been frozen since the request arrived.
        let doc = editable().await?;
        let mut tx = state.tenant(&access.org_id).await?;
        let edits: Vec<Value> = sqlx::query_scalar(
            "SELECT json_build_object('anchorStart', anchor_start, 'anchorEnd', anchor_end, \
             'textBefore', text_before, 'textAfter', text_after, 'fields', fields) \
             FROM agent_document_edits WHERE org_id = $1 AND id = ANY($2::uuid[]) ORDER BY created_at, id",
        )
        .bind(&access.org_id)
        .bind(&claimed)
        .fetch_all(&mut *tx)
        .await?;
        drop(tx);
        let answer = doc
            .ask(json!({"op": "revert", "edits": edits, "userId": access.user_id}))
            .await?;
        if answer["reverted"] == true {
            Ok(doc)
        } else {
            Err(ApiError::conflict(
                "what the agent wrote has since been changed, so it was left as it is",
            ))
        }
    }
    .await;
    let doc = match reverted {
        Ok(doc) => doc,
        Err(error) => {
            release(&state, &access, &claimed).await?;
            return Err(error);
        }
    };
    // The undo is already in the document: a version that cannot be captured does not make it a failure.
    if versions::capture(&doc, "agent_edit", Some("undo"))
        .await
        .is_err()
    {
        tracing::error!("an undone agent edit was not versioned");
    }
    let after = rows(&state, &access, conversation.id).await?;
    let edit = document_edit(after.iter().filter(|row| call(row) == key).collect());
    Ok(json!({ "edit": edit }))
}
