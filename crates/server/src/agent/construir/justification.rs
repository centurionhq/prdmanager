//! What justifies the business case or MRD of a conversation (`api/construir-justification.ts`), chosen
//! or written by the person: the agent has no tool for it.

use std::sync::Arc;

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::request::Parts,
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde_json::{json, Value};

use super::{conversation, document, frozen, require_construir, writable, Params};
use crate::{
    agent::{routes, Shared},
    auth::ProjectAccess,
    derived,
    error::ApiError,
    livedoc::{detached, versions, Doc, Origin},
    permissions::Action,
    state::AppState,
    writes,
};

const MAX_IDS: usize = 20;
/// `AGENT_USER_MESSAGE_MAX_LENGTH`.
const MAX_TEXT: usize = 8_000;

enum Given {
    Ids(Vec<String>),
    Text(String),
}

fn given(body: &Bytes) -> Option<Given> {
    let body: Value = serde_json::from_slice(body).ok()?;
    let body = body.as_object().filter(|body| body.len() == 1)?;
    if let Some(text) = body.get("text") {
        let text = text.as_str()?.trim();
        let fits = !text.is_empty() && text.encode_utf16().count() <= MAX_TEXT;
        return fits.then(|| Given::Text(text.to_owned()));
    }
    let ids = body.get("ids")?.as_array()?;
    if ids.is_empty() || ids.len() > MAX_IDS {
        return None;
    }
    ids.iter()
        .map(|id| id.as_str().map(str::to_owned))
        .collect::<Option<_>>()
        .map(Given::Ids)
}

/// The conversation's document, only when it is a BC or a MRD: the rest are born with their links.
async fn justifiable(
    state: &AppState,
    access: &ProjectAccess,
    Path(params): &Params,
) -> Result<Doc, ApiError> {
    let conversation = conversation(state, access, params).await?;
    let id = conversation.document_id.ok_or_else(ApiError::not_found)?;
    document(state, access, id)
        .await?
        .filter(|doc| matches!(doc.row.kind.as_str(), "BC" | "MRD"))
        .ok_or_else(ApiError::not_found)
}

/// The feedback and artifacts that can justify a document, by id.
async fn candidates(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<Vec<(String, Value)>, ApiError> {
    let project = derived::project(state, &access.org_id, &access.project_id).await?;
    let _permit = derived::permit().await?;
    let scan = derived::scan(state, &project).await?;
    let mut found: Vec<(String, Value)> = scan
        .docs
        .iter()
        .filter_map(|doc| {
            let kind = doc.frontmatter.get("type")?.as_str()?;
            let discarded = matches!(doc.node.status.as_str(), "dismissed" | "duplicate");
            (matches!(kind, "FB" | "ART") && !discarded).then(|| {
                let shown = json!({ "id": doc.node.id, "kind": kind, "title": doc.node.title });
                (doc.node.id.clone(), shown)
            })
        })
        .collect();
    found.sort_by_cached_key(|(id, _)| {
        let (prefix, number) = id.rsplit_once('-').unwrap_or((id, ""));
        (prefix.to_owned(), number.parse::<u64>().unwrap_or(0))
    });
    Ok(found)
}

pub(super) async fn options(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    let doc = justifiable(&state, &access, &params).await?;
    // A draft nobody has opened yet has no live copy, and nothing linked either.
    let mut linked = Vec::new();
    if doc.has_history().await? {
        let (.., captured) = versions::rendered(&doc).await?;
        let held = captured["fields"]["justified_by"].as_array();
        linked = held
            .into_iter()
            .flatten()
            .filter(|id| id.is_string())
            .cloned()
            .collect();
    }
    let candidates: Vec<Value> = candidates(&state, &access)
        .await?
        .into_iter()
        .map(|(_, shown)| shown)
        .collect();
    Ok(Json(json!({
        "docId": doc.row.doc_id,
        "justifiedBy": linked,
        "candidates": candidates,
        "canRegister": access.require(Action::SubmitFeedback).is_ok(),
    })))
}

pub(super) async fn justify(
    State(state): State<AppState>,
    Extension(shared): Extension<Arc<Shared>>,
    origin: Origin,
    access: ProjectAccess,
    params: Params,
    parts: Parts,
    body: Bytes,
) -> Result<Response, ApiError> {
    require_construir(&access)?;
    let given = given(&body).ok_or_else(|| ApiError::validation("invalid body"))?;
    if let Some(limited) = routes::limited(&shared, &access.user_id) {
        return Ok(limited);
    }
    let doc = justifiable(&state, &access, &params).await?;
    // Checked before a feedback is registered for a document that could not take it.
    if !writable(&doc) {
        return Err(frozen());
    }
    let written = detached(write(doc, given, origin, parts)).await?;
    Ok(Json(written).into_response())
}

async fn write(doc: Doc, given: Given, origin: Origin, parts: Parts) -> Result<Value, ApiError> {
    let chosen = match given {
        Given::Text(text) => {
            doc.access.require(Action::SubmitFeedback)?;
            let (state, access) = (doc.state.clone(), doc.access.clone());
            let submitted =
                writes::submit_construir_feedback(state, access, parts, &text, None).await?;
            vec![submitted["id"].as_str().unwrap_or_default().to_owned()]
        }
        Given::Ids(ids) => {
            let offered = candidates(&doc.state, &doc.access).await?;
            if ids
                .iter()
                .any(|id| offered.iter().all(|(one, _)| one != id))
            {
                return Err(ApiError::validation(
                    "only a feedback or an artifact of this project can justify a document",
                ));
            }
            ids
        }
    };
    let doc = Doc::find(doc.state.clone(), doc.access.clone(), &doc.row.doc_id).await?;
    if !writable(&doc) {
        return Err(frozen());
    }
    let written = doc
        .ask(json!({"op": "justify", "ids": chosen, "userId": doc.access.user_id}))
        .await?;
    // What follows a write that already happened is logged if it fails, never reported as a failure: a
    // retry would register the same feedback twice.
    if versions::capture(&doc, "manual", Some("justification"))
        .await
        .is_err()
    {
        tracing::error!("a justification was written but not versioned");
    }
    let recorded = async {
        let mut tx = doc.state.tenant(&doc.access.org_id).await?;
        let metadata = json!({ "justifiedBy": chosen, "via": "construir" });
        doc.audit(&mut tx, origin, "document.justified", metadata)
            .await?;
        tx.commit().await?;
        Ok::<_, ApiError>(())
    };
    if recorded.await.is_err() {
        tracing::error!("a justification was written but not audited");
    }
    Ok(json!({ "justifiedBy": written["justifiedBy"] }))
}
