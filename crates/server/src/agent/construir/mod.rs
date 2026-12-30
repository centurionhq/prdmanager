//! Construir (WO-1363): what the person does with a conversation outside its turns. Registered only with
//! `PRDM_GATEWAY_AGENT=1` and `PRDM_GATEWAY_LIVEDOC=1`.

mod cards;
mod compose;
mod design;
mod draft_rules;
mod justification;
mod offboard;
mod requirements;
mod research;
mod routes;
mod tools;
mod turn;
mod undo;

pub(super) use research::Remembered;

use std::{collections::BTreeMap, sync::Arc};

use axum::{
    routing::{delete, get, post},
    Extension, Router,
};
use uuid::Uuid;

use super::{relay, Shared};
use crate::{
    api::SecurityHeaders, auth::ProjectAccess, error::ApiError, livedoc::Doc, permissions::Action,
    state::AppState, store::audit,
};

type Params = axum::extract::Path<BTreeMap<String, String>>;

const BASE: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/construir";

pub(super) fn router(shared: Arc<Shared>) -> Router<AppState> {
    let conversation = format!("{BASE}/conversations/{{conversation_id}}");
    Router::new()
        .route(
            &format!("{BASE}/preferences/{{preference_id}}"),
            delete(remove_preference),
        )
        .route(
            &format!("{conversation}/requirements"),
            get(requirements::get),
        )
        .route(
            &format!("{conversation}/justification"),
            get(justification::options).post(justification::justify),
        )
        .route(
            &format!("{conversation}/edits/{{edit_id}}/undo"),
            post(undo::undo),
        )
        .route(
            &format!("{conversation}/import-preview"),
            post(offboard::import_preview),
        )
        .route(
            &format!("{conversation}/designs/{{design_id}}/discard-copy"),
            post(offboard::discard_copy),
        )
        .layer(Extension(shared))
}

/// The turns of a conversation, under `conversation`. They finish their own answers.
pub(super) fn turns(
    shared: Arc<Shared>,
    upstream: relay::Upstream,
    headers: SecurityHeaders,
    conversation: &str,
) -> Router<AppState> {
    let gate = routes::Gate::new(shared, upstream, headers);
    Router::new()
        .route(&format!("{conversation}/messages"), post(routes::message))
        .route(&format!("{conversation}/card"), post(routes::card))
        .route(&format!("{conversation}/stop"), post(routes::stop))
        .layer(Extension(gate))
}

/// Both permissions of Construir.
fn require_construir(access: &ProjectAccess) -> Result<(), ApiError> {
    access.require(Action::UseAgent)?;
    access.require(Action::EditDocument)
}

/// A uuid of the path; anything else names nothing.
fn uuid_param(params: &BTreeMap<String, String>, name: &str) -> Result<Uuid, ApiError> {
    params
        .get(name)
        .filter(|value| value.len() == 36)
        .and_then(|value| Uuid::try_parse(value).ok())
        .ok_or_else(ApiError::not_found)
}

struct Conversation {
    id: Uuid,
    document_id: Option<Uuid>,
}

/// The person's own conversation of Construir.
async fn conversation(
    state: &AppState,
    access: &ProjectAccess,
    params: &BTreeMap<String, String>,
) -> Result<Conversation, ApiError> {
    let id = uuid_param(params, "conversation_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    let found: Option<Option<Uuid>> = sqlx::query_scalar(
        "SELECT document_id FROM agent_conversations
         WHERE org_id = $1 AND project_id = $2::uuid AND id = $3 AND owner_id = $4 AND origin = 'construir'",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(id)
    .bind(&access.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let document_id = found.ok_or_else(ApiError::not_found)?;
    Ok(Conversation { id, document_id })
}

/// A document of the project by its row.
async fn document(
    state: &AppState,
    access: &ProjectAccess,
    id: Uuid,
) -> Result<Option<Doc>, ApiError> {
    let mut tx = state.tenant(&access.org_id).await?;
    let doc_id: Option<String> =
        sqlx::query_scalar("SELECT doc_id FROM documents WHERE id = $1 AND project_id = $2::uuid")
            .bind(id)
            .bind(&access.project_id)
            .fetch_optional(&mut *tx)
            .await?;
    drop(tx);
    match doc_id {
        Some(doc_id) => Doc::find(state.clone(), access.clone(), &doc_id)
            .await
            .map(Some),
        None => Ok(None),
    }
}

/// Whether the agent, or what undoes it, may still write the document.
fn writable(doc: &Doc) -> bool {
    doc.row.origin != "generated"
        && matches!(doc.row.workflow_state.as_str(), "draft" | "in_review")
}

fn frozen() -> ApiError {
    ApiError::conflict("this document can no longer be edited")
}

async fn remove_preference(
    axum::extract::State(state): axum::extract::State<AppState>,
    origin: crate::livedoc::Origin,
    access: ProjectAccess,
    axum::extract::Path(params): Params,
) -> Result<axum::Json<serde_json::Value>, ApiError> {
    require_construir(&access)?;
    let id = uuid_param(&params, "preference_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    let removed = sqlx::query(
        "DELETE FROM project_preferences WHERE org_id = $1 AND project_id = $2::uuid AND id = $3",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if removed.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    audit::record(
        &mut tx,
        &audit::Entry {
            project_id: Some(access.project_id.parse().map_err(ApiError::internal)?),
            actor_type: "user".to_owned(),
            actor_id: access.user_id.clone(),
            action: "preference.deleted".to_owned(),
            target: params.get("preference_id").cloned().unwrap_or_default(),
            metadata: serde_json::Map::new(),
            ip: origin.ip,
            user_agent: origin.user_agent,
        },
    )
    .await
    .map_err(ApiError::internal)?;
    tx.commit().await?;
    Ok(axum::Json(serde_json::json!({ "removed": true })))
}
