//! `GET .../code-refs` (`api/project-code-history.ts`): every reported code ref of the project, with its
//! verdict in the drift report as it would be now, `null` where the report leaves it out.

use std::collections::{HashMap, HashSet};

use axum::{extract::State, routing::get, Json, Router};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};

use crate::{
    auth::ProjectAccess, documents::iso, error::ApiError, permissions::Action, query::Query,
    state::AppState,
};

const ROUTE: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/code-refs";

pub(super) fn router() -> Router<AppState> {
    Router::new().route(ROUTE, get(code_refs))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct CodeRef {
    project_id: String,
    org_id: String,
    blueprint_id: String,
    ref_key: String,
    path: String,
    symbol: Option<String>,
    hash: Option<String>,
    hash_algo_version: i32,
    report_id: String,
    head_sha: String,
    #[serde(serialize_with = "iso")]
    updated_at: DateTime<Utc>,
    #[sqlx(skip)]
    verdict: Option<Value>,
}

/// `blueprints` is a comma-separated list of ids; without it, everything. `verdicts=0` skips the
/// report, which parses every document: every verdict is then `null`.
async fn code_refs(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let wanted: Option<HashSet<&str>> = query
        .text("blueprints")?
        .map(|ids| ids.split(',').collect());
    let skip_verdicts = query.choice("verdicts", &["0"])?.is_some();
    // The permit is held for as long as the report is alive.
    let report = if skip_verdicts {
        None
    } else {
        let project = super::project(&state, &access.org_id, &access.project_id).await?;
        let permit = super::permit().await?;
        Some((super::inspect(&state, &project).await?, permit))
    };
    let mut tx = state.tenant(&access.org_id).await?;
    let mut refs: Vec<CodeRef> = sqlx::query_as(
        "SELECT project_id::text AS project_id, org_id, blueprint_id, ref_key, path, symbol, hash, \
         hash_algo_version, report_id::text AS report_id, head_sha, updated_at \
         FROM project_code_refs WHERE project_id = $1::uuid",
    )
    .bind(&access.project_id)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    if let Some(wanted) = wanted {
        refs.retain(|code| wanted.contains(code.blueprint_id.as_str()));
    }
    let verdicts: HashMap<(&str, &str), Value> = report
        .iter()
        .flat_map(|(report, _)| &report.governed)
        .map(|entry| {
            let governed = &entry.governed;
            (
                (governed.blueprint_id.as_str(), governed.key.as_str()),
                json!({"status": governed.status, "reason": governed.reason}),
            )
        })
        .collect();
    for code in &mut refs {
        code.verdict = verdicts
            .get(&(code.blueprint_id.as_str(), code.ref_key.as_str()))
            .cloned();
    }
    Ok(Json(json!({ "refs": refs })))
}
