//! The line board, the metrics and whether a feature can be closed (`api/line-board.ts`,
//! `api/project-metrics.ts` and `api/close-feature.ts`).

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::Utc;
use falkordb::FalkorValue;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::{
    auth::ProjectAccess,
    engine::{Project, RefreshReport},
    error::ApiError,
    permissions::Action,
    rules::{
        frontmatter_document::ParsedDoc,
        lifecycle_attribution::{attribute_issue, compute_andon},
        lifecycle_close::{evaluate_readiness, Readiness},
        lifecycle_station::{derive_line_board, LineBoard},
        metrics::{compute, traced_features, FeatureRow, Raw},
    },
    state::AppState,
};

const PROJECT: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}";
/// `MAX_DEPTH` of the Feature Tree.
const MAX_DEPTH: usize = 25;
/// `UNTRACED_COMMITS_LIMIT`.
const UNTRACED_LIMIT: i64 = 200;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route(&format!("{PROJECT}/line-board"), get(line_board))
        .route(&format!("{PROJECT}/metrics"), get(metrics_route))
        .route(
            &format!("{PROJECT}/documents/{{doc_id}}/closure-readiness"),
            get(closure_readiness),
        )
}

/// The line board with the andon its issues call for.
pub(super) fn board_of(docs: &[ParsedDoc], report: &RefreshReport) -> LineBoard {
    let attributed: Vec<_> = report
        .issues
        .iter()
        .map(|issue| (issue.severity, attribute_issue(issue, docs)))
        .collect();
    compute_andon(&attributed, derive_line_board(docs))
}

fn to_json(value: impl serde::Serialize) -> Result<Value, ApiError> {
    serde_json::to_value(value).map_err(ApiError::internal)
}

async fn line_board(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let project = super::project(&state, &access.org_id, &access.project_id).await?;
    let _permit = super::permit().await?;
    let report = super::inspect(&state, &project).await?;
    let scan = super::scan(&state, &project).await?;
    Ok(Json(to_json(board_of(&scan.docs, &report))?))
}

pub(crate) async fn readiness(
    state: &AppState,
    project: &Project,
    feature_id: &str,
) -> Result<Readiness, ApiError> {
    let _permit = super::permit().await?;
    let report = super::inspect(state, project).await?;
    let scan = super::scan(state, project).await?;
    Ok(evaluate_readiness(
        &scan.docs,
        feature_id,
        &report.issues,
        report.errors.len(),
    ))
}

#[derive(Deserialize)]
struct DocumentPath {
    doc_id: String,
}

async fn closure_readiness(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(path): Path<DocumentPath>,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let project = super::project(&state, &access.org_id, &access.project_id).await?;
    let readiness = readiness(&state, &project, &path.doc_id).await?;
    Ok(Json(json!({ "readiness": readiness })))
}

/// `METRICS_RAW` of `graph/falkor/queries.ts`.
const METRICS_RAW: &str = "
  CALL {
    MATCH ()-[g:GOVERNED_BY]->(bp) WHERE bp.project_id = $projectId
    RETURN count(g) AS governedTotal, sum(CASE WHEN g.status = 'synced' THEN 1 ELSE 0 END) AS governedSynced
  }
  CALL {
    MATCH (f:Feature {project_id: $projectId})
    WITH f ORDER BY f.id
    RETURN collect({id: f.id, kind: f.kind, title: coalesce(f.title, f.id), status: coalesce(f.status, ''),
                    links: [(f)-[:EVOLVES_FROM|JUSTIFIED_BY]-(n:Feature) | n.id],
                    governed: size([(f)<-[:ARCHITECTS]-(:Blueprint {project_id: $projectId})<-[:GOVERNED_BY]-(c:CodeRef {project_id: $projectId}) | c.key]) > 0}) AS features
  }
  CALL {
    MATCH (c:Commit {project_id: $projectId})
    OPTIONAL MATCH (c)-[:RESOLVES]->(:WorkOrder)-[:IMPLEMENTS]->(:Blueprint)-[:ARCHITECTS]->(ft:Feature)
    WITH c, count(ft) AS paths
    RETURN count(c) AS commitsTotal,
           sum(CASE WHEN size(c.refs) > 0 THEN 1 ELSE 0 END) AS commitsWithRefs,
           sum(CASE WHEN paths > 0 THEN 1 ELSE 0 END) AS commitsTraced
  }
  CALL {
    MATCH (wo:WorkOrder {project_id: $projectId}) WITH wo ORDER BY wo.id
    RETURN collect({id: wo.id, status: wo.status, assignedTo: wo.assigned_to, createdAt: wo.created_at, claimedAt: wo.claimed_at, completedAt: wo.completed_at}) AS workOrders
  }
  CALL {
    OPTIONAL MATCH (p:Project {id: $projectId})
    RETURN p.commits_branch AS commitsBranch, p.commits_sha AS commitsSha, p.commits_reported_at AS commitsReportedAt
  }
  RETURN governedTotal, governedSynced, features, commitsTotal, commitsWithRefs, commitsTraced, workOrders, commitsBranch, commitsSha, commitsReportedAt";

const METRICS_COLUMNS: [&str; 10] = [
    "governedTotal",
    "governedSynced",
    "features",
    "commitsTotal",
    "commitsWithRefs",
    "commitsTraced",
    "workOrders",
    "commitsBranch",
    "commitsSha",
    "commitsReportedAt",
];

macro_rules! untraced {
    () => {
        "MATCH (c:Commit {project_id: $projectId})
  WITH c, size(c.refs) > 0 AS hasRefs
  WHERE NOT (c)-[:RESOLVES]->(:WorkOrder)-[:IMPLEMENTS]->(:Blueprint)-[:ARCHITECTS]->(:Feature)"
    };
}

/// `untracedCommitClassCypher('c')`.
macro_rules! class {
    () => {
        "CASE
    WHEN coalesce(c.parentCount, 0) >= 2 THEN 'merge'
    WHEN (size(coalesce(c.files, [])) > 0 AND all(f IN coalesce(c.files, []) WHERE f STARTS WITH 'docs/' OR f STARTS WITH '.prdm/' OR f STARTS WITH 'design/' OR f ENDS WITH '.md'))
      OR (size(coalesce(c.files, [])) = 0 AND coalesce(c.subject, '') =~ $bookkeepingSubject) THEN 'bookkeeping'
    ELSE 'code'
  END"
    };
}

const BOOKKEEPING_SUBJECT: &str = r"^(chore|docs|build|ci)(\(|:|!)?\b.*$";

const UNTRACED_COMMITS: &str = concat!(
    untraced!(),
    "
  WITH hasRefs, ",
    class!(),
    " AS cls
  WITH count(*) AS total,
       coalesce(sum(CASE WHEN hasRefs THEN 1 ELSE 0 END), 0) AS danglingRefs,
       coalesce(sum(CASE WHEN cls = 'merge' THEN 1 ELSE 0 END), 0) AS mergeCount,
       coalesce(sum(CASE WHEN cls = 'bookkeeping' THEN 1 ELSE 0 END), 0) AS bookkeepingCount,
       coalesce(sum(CASE WHEN cls = 'code' THEN 1 ELSE 0 END), 0) AS codeCount
  CALL {
    ",
    untraced!(),
    "
    RETURN {sha: c.sha, subject: coalesce(c.subject, ''), author: coalesce(c.author, ''), date: coalesce(c.date, ''), files: coalesce(c.files, []), gap: CASE WHEN hasRefs THEN 'dangling_refs' ELSE 'no_refs' END, class: ",
    class!(),
    "} AS item
    ORDER BY c.date DESC, c.sha ASC
    LIMIT $limit
  }
  RETURN total, danglingRefs, mergeCount, bookkeepingCount, codeCount, collect(item) AS items"
);

/// `sum` gives floats, which are counts.
#[allow(clippy::cast_possible_truncation)]
fn count(value: &Value) -> i64 {
    value
        .as_i64()
        .unwrap_or_else(|| value.as_f64().unwrap_or_default() as i64)
}

async fn raw(state: &AppState, graph_project_id: &str) -> Result<Raw, ApiError> {
    let params: Vec<(&str, FalkorValue)> = Vec::new();
    let rows = state
        .graph_rows(graph_project_id, METRICS_RAW, params)
        .await?;
    let Some(row) = rows.into_iter().next() else {
        return Ok(Raw::default());
    };
    let mut row: Map<String, Value> = METRICS_COLUMNS
        .iter()
        .map(|name| (*name).to_owned())
        .zip(row)
        .collect();
    if let Some(synced) = row.get_mut("governedSynced") {
        *synced = count(synced).into();
    }
    for name in ["commitsWithRefs", "commitsTraced"] {
        if let Some(value) = row.get_mut(name) {
            *value = count(value).into();
        }
    }
    let features = row.insert("features".into(), json!([]));
    let features =
        Vec::<FeatureRow>::deserialize(features.unwrap_or_default()).map_err(ApiError::internal)?;
    let mut raw = Raw::deserialize(Value::Object(row)).map_err(ApiError::internal)?;
    raw.features = traced_features(features, MAX_DEPTH);
    Ok(raw)
}

async fn untraced(state: &AppState, graph_project_id: &str) -> Result<Value, ApiError> {
    let params = vec![
        ("limit", FalkorValue::I64(UNTRACED_LIMIT)),
        (
            "bookkeepingSubject",
            FalkorValue::String(BOOKKEEPING_SUBJECT.to_owned()),
        ),
    ];
    let rows = state
        .graph_rows(graph_project_id, UNTRACED_COMMITS, params)
        .await?;
    let row = rows.into_iter().next().unwrap_or_default();
    let column = |at: usize| row.get(at).map_or(0, count);
    let items = row.get(5).cloned().unwrap_or_else(|| json!([]));
    let shown = items.as_array().map_or(0, Vec::len);
    Ok(json!({
        "total": column(0),
        "danglingRefs": column(1),
        "byClass": { "merge": column(2), "bookkeeping": column(3), "code": column(4) },
        "truncated": usize::try_from(column(0)).is_ok_and(|total| total > shown),
        "items": items,
    }))
}

/// `getMetrics`: what the graph says and the capacities of the documents.
pub(crate) async fn metrics(state: &AppState, project: &Project) -> Result<Value, ApiError> {
    let raw = raw(state, &project.graph_project_id).await?;
    let untraced = untraced(state, &project.graph_project_id).await?;
    let _permit = super::permit().await?;
    let scan = super::scan(state, project).await?;
    to_json(compute(&raw, untraced, &scan.docs, Utc::now()))
}

async fn metrics_route(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let project = super::project(&state, &access.org_id, &access.project_id).await?;
    Ok(Json(metrics(&state, &project).await?))
}
