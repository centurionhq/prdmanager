//! The live drift and the detail of a report (`api/graph.ts` and `api/project-drift-issues.ts`). The
//! dashboard of stored reports is in [`crate::history`].

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::ProjectAccess,
    error::ApiError,
    history::{report_result, ReportIssue, Severity},
    permissions::Action,
    rules::{
        drift::Issue, frontmatter_document::ParsedDoc, frontmatter_hash::sha256_hex,
        frontmatter_js::stringify, lifecycle_attribution::attribute_issue,
    },
    state::AppState,
    store::code_state::iso,
};

macro_rules! route {
    ($rest:literal) => {
        concat!(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/drift",
            $rest
        )
    };
}

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route(route!(""), get(live))
        .route(route!("/issues"), get(issues))
        .route(route!("/reports/{report_id}"), get(report))
}

/// `GET .../drift`: the report of `inspect()`.
async fn live(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let project = super::project(&state, &access.org_id, &access.project_id).await?;
    let _permit = super::permit().await?;
    let report = super::inspect(&state, &project).await?;
    Ok(Json(
        serde_json::to_value(report).map_err(ApiError::internal)?,
    ))
}

/// An issue as `driftIssueDtoSchema` takes it: what it says, where it sits on the line and an id that
/// is the same for the same issue.
fn dto(issue: &Value, docs: &[ParsedDoc], detected_at: &str) -> Result<Value, ApiError> {
    let attribution = attribute_issue(
        &Issue::deserialize(issue).map_err(ApiError::internal)?,
        docs,
    );
    let identity = json!([
        issue["kind"],
        issue["nodeId"],
        issue["target"],
        issue["message"]
    ]);
    let mut dto = json!({
        "kind": issue["kind"],
        "severity": issue["severity"],
        "nodeId": issue["nodeId"],
        "message": issue["message"],
        "id": &sha256_hex(&stringify(&identity))[..16],
        "featureIds": attribution.feature_ids,
        "blueprintId": attribution.blueprint_id,
        "station": attribution.station,
        "detectedAt": detected_at,
    });
    if let Some(target) = issue.get("target") {
        dto["target"] = target.clone();
    }
    Ok(dto)
}

/// `GET .../drift/issues`.
async fn issues(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let project = super::project(&state, &access.org_id, &access.project_id).await?;
    let _permit = super::permit().await?;
    let report = super::inspect(&state, &project).await?;
    let scan = super::scan(&state, &project).await?;
    let now = iso(Utc::now());
    let issues = report
        .issues
        .iter()
        .map(|issue| {
            let issue = serde_json::to_value(issue).map_err(ApiError::internal)?;
            dto(&issue, &scan.docs, &now)
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({ "issues": issues })))
}

fn stored(issue: &ReportIssue) -> Value {
    let severity = match issue.severity {
        Severity::Error => "error",
        Severity::Warning => "warning",
    };
    let mut value = json!({
        "kind": issue.kind,
        "severity": severity,
        "nodeId": issue.node_id,
        "message": issue.message,
    });
    if let Some(target) = &issue.target {
        value["target"] = target.as_str().into();
    }
    value
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    mode: String,
    head_sha: String,
    branch: Option<String>,
    token_name: String,
    result: Value,
    created_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct ReportPath {
    report_id: String,
}

/// `GET .../drift/reports/{report_id}`: one stored report with its issues placed on today's documents.
async fn report(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(path): Path<ReportPath>,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let row: Row = sqlx::query_as(
        "SELECT r.id::text AS id, r.mode::text AS mode, r.head_sha, r.branch, t.name AS token_name, \
                r.result, r.created_at \
         FROM code_reports r JOIN api_tokens t ON t.id = r.token_id \
         WHERE r.id = $1::uuid AND r.project_id = $2::uuid",
    )
    .bind(&path.report_id)
    .bind(&access.project_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::not_found())?;
    // Back to the pool before the documents take a connection of their own.
    drop(tx);
    let project = super::project(&state, &access.org_id, &access.project_id).await?;
    let _permit = super::permit().await?;
    let scan = super::scan(&state, &project).await?;
    let result = report_result(row.result);
    let detected_at = iso(row.created_at);
    let issues = result
        .iter()
        .flat_map(|result| &result.issues)
        .map(|issue| dto(&stored(issue), &scan.docs, &detected_at))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({
        "id": row.id,
        "mode": row.mode,
        "headSha": row.head_sha,
        "branch": row.branch,
        "tokenName": row.token_name,
        "issueCount": issues.len(),
        "hasBlockingIssues": result.is_some_and(|result| result.has_blocking_issues),
        "createdAt": detected_at,
        "issues": issues,
    })))
}
