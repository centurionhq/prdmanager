//! `GET .../graph/full`, as `packages/server/src/api/graph.ts` answers it (SDD-175 phase 1).

use axum::{extract::State, routing::get, Json, Router};
use serde_json::{json, Value};

use crate::{auth::ProjectAccess, error::ApiError, state::AppState};

const PATH: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/graph/full";

/// `FULL_GRAPH` of `packages/core/src/graph/falkor/queries.ts`, with its projection written out.
const FULL_GRAPH: &str = "
  CALL { MATCH (n) WHERE (n:Node OR n:CodeRef OR n:Commit) AND n.project_id = $projectId RETURN collect(n) AS ns }
  CALL {
    MATCH (a)-[r:EVOLVES_FROM|ARCHITECTS|IMPLEMENTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY|GOVERNED_BY|RESOLVES]->(b)
    WHERE a.project_id = $projectId AND b.project_id = $projectId
    RETURN collect(r) AS rs
  }
  RETURN [n IN ns | {ref: n.ref, label: [l IN labels(n) WHERE l <> 'Node'][0], kind: n.kind, title: coalesce(n.title, n.subject, n.key, n.id), status: n.status, date: n.date, sha: n.sha}] AS nodes,
         [r IN rs | {from: startNode(r).ref, to: endNode(r).ref, type: type(r), status: r.status, reviewNeeded: coalesce(r.review_needed, false)}] AS edges";

pub(crate) fn router() -> Router<AppState> {
    Router::new().route(PATH, get(full_graph))
}

async fn full_graph(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    let params: [(&str, &str); 0] = [];
    let rows = state
        .graph_rows(&access.graph_project_id, FULL_GRAPH, params)
        .await?;
    let Some(row) = rows.into_iter().next() else {
        return Ok(Json(json!({ "nodes": [], "edges": [] })));
    };
    match <[Value; 2]>::try_from(row) {
        Ok([nodes, edges]) => Ok(Json(json!({ "nodes": nodes, "edges": edges }))),
        Err(_) => Err(ApiError::internal("the graph query returned other columns")),
    }
}
