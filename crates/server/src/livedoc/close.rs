//! Closing a feature, forced or not (`api/close-feature.ts` and `core/src/lifecycle/close.ts`).

use axum::{body::Bytes, extract::State, Json};
use chrono::{SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{detached, object, param, Origin, Params};
use crate::{
    auth::ProjectAccess,
    derived,
    engine::{self, EngineTx, Project},
    error::ApiError,
    permissions::Action,
    rules::lifecycle_close::{
        describe_failures, evaluate_readiness, split_failures, Bypassable, Readiness,
    },
    state::AppState,
    store::{audit, StoreError},
};

/// `FORCE_CLOSE_BYPASSABLE_CHECKS` and the reason of a forced close.
struct Forced {
    reason: String,
    bypass: Vec<Bypassable>,
}

/// Every refusal of the engine is a 409 in Node.
fn refused(error: StoreError) -> ApiError {
    match error {
        StoreError::Refused(message) => ApiError::conflict(message),
        error => ApiError::internal(error),
    }
}

/// The checks `forced` skips, or the 409 naming those that still fail. `stale`: they passed before.
fn passing(
    readiness: &Readiness,
    forced: Option<&Forced>,
    stale: bool,
) -> Result<Vec<Value>, ApiError> {
    let bypass = forced.map_or(&[][..], |forced| &forced.bypass);
    let (blocking, bypassed) = split_failures(readiness, bypass);
    if !blocking.is_empty() {
        let feature = &readiness.feature_id;
        let kind = if forced.is_some() {
            "force-close"
        } else {
            "close"
        };
        let failures = describe_failures(&blocking);
        return Err(ApiError::conflict(if stale {
            format!("{feature} is no longer ready to {kind} (something changed since the readiness check): {failures}")
        } else {
            format!("{feature} is not ready to {kind}: {failures}")
        }));
    }
    Ok(bypassed
        .iter()
        .map(|check| json!({"name": check.name, "detail": check.detail}))
        .collect())
}

/// Commits what only the owner of the collaboration can finish.
async fn commit(state: &AppState, mut tx: EngineTx) -> Result<(), ApiError> {
    let graph = state
        .graph_publisher()
        .ok_or_else(|| ApiError::internal("no graph to publish to"))?;
    if tx
        .needs_node_for_live_docs(state.live_docs())
        .await
        .map_err(refused)?
    {
        return Err(ApiError::internal("Node owns the collaboration"));
    }
    tx.commit(Some(graph)).await.map_err(refused)?;
    Ok(())
}

async fn run(
    state: AppState,
    access: ProjectAccess,
    feature: String,
    forced: Option<Forced>,
    origin: Origin,
) -> Result<Json<Value>, ApiError> {
    let project: Project = derived::project(&state, &access.org_id, &access.project_id).await?;
    // First without the lock, so that a hopeless request fails fast.
    let readiness = derived::readiness(&state, &project, &feature).await?;
    passing(&readiness, forced.as_ref(), false)?;

    let closed_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let closed_by = format!("dev:{}", access.user_id);
    let mut tx = EngineTx::begin(state.pool(), project.clone())
        .await
        .map_err(refused)?;
    // And again under it: a document may have changed in between.
    let bypassed = {
        let _permit = derived::permit().await?;
        let scan = engine::scan(tx.conn(), &project).await.map_err(refused)?;
        let report = engine::inspect(tx.conn(), &project)
            .await
            .map_err(refused)?;
        let readiness =
            evaluate_readiness(&scan.docs, &feature, &report.issues, report.errors.len());
        passing(&readiness, forced.as_ref(), true)?
    };
    let mut fields = Map::from_iter([
        ("status".to_owned(), Value::from("closed")),
        ("closed_at".to_owned(), Value::from(closed_at.as_str())),
        ("closed_by".to_owned(), Value::from(closed_by.as_str())),
    ]);
    if let Some(forced) = &forced {
        fields.insert("close_reason".to_owned(), forced.reason.as_str().into());
        fields.insert("closed_forced".to_owned(), true.into());
    }
    tx.update_document(&feature, &fields)
        .await
        .map_err(refused)?;
    engine::refresh(&mut tx).await.map_err(refused)?;
    commit(&state, tx).await?;

    let mut tx = EngineTx::begin(state.pool(), project.clone())
        .await
        .map_err(refused)?;
    let report = engine::acknowledge(&mut tx, &feature)
        .await
        .map_err(refused)?;
    commit(&state, tx).await?;

    let mut result = json!({
        "featureId": feature,
        "closedAt": closed_at,
        "closedBy": closed_by,
        "report": report,
    });
    let (action, metadata) = match forced {
        Some(forced) => {
            result["reason"] = forced.reason.as_str().into();
            result["bypassed"] = bypassed.clone().into();
            let metadata = json!({"reason": forced.reason, "bypassedChecks": bypassed});
            ("feature.force_closed", metadata)
        }
        None => (
            "feature.closed",
            json!({"closedAt": closed_at, "closedBy": closed_by}),
        ),
    };
    let mut tx = state.tenant(&access.org_id).await?;
    audit::record(
        &mut tx,
        &audit::Entry {
            project_id: Some(project.id),
            actor_type: "user".to_owned(),
            actor_id: access.user_id,
            action: action.to_owned(),
            target: feature,
            metadata: metadata.as_object().cloned().unwrap_or_default(),
            ip: origin.ip,
            user_agent: origin.user_agent,
        },
    )
    .await
    .map_err(refused)?;
    tx.commit().await?;
    Ok(Json(json!({ "result": result })))
}

pub(super) async fn close(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
    origin: Origin,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::CloseFeature)?;
    let feature = param(&params, "doc_id").to_owned();
    detached(run(state, access, feature, None, origin)).await
}

/// `forceCloseFeatureInputSchema`.
fn forced(body: &Map<String, Value>) -> Option<Forced> {
    let reason = body.get("reason")?.as_str()?.trim();
    let bypass = Vec::<Bypassable>::deserialize(body.get("bypass")?).ok()?;
    ((1..=2000).contains(&reason.encode_utf16().count()) && !bypass.is_empty()).then(|| Forced {
        reason: reason.to_owned(),
        bypass,
    })
}

pub(super) async fn force_close(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
    origin: Origin,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::ForceCloseFeature)?;
    let forced = forced(&object(&body)?).ok_or_else(|| ApiError::validation("invalid body"))?;
    let feature = param(&params, "doc_id").to_owned();
    detached(run(state, access, feature, Some(forced), origin)).await
}
