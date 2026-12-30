//! Reads of the graph other than the full one (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].
//! The routes and their Cypher are those of `packages/server/src/api/graph.ts` and
//! `packages/core/src/graph/falkor`.

use std::collections::{HashMap, HashSet};

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use falkordb::FalkorValue;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{auth::ProjectAccess, error::ApiError, permissions::Action, state::AppState};

macro_rules! route {
    ($rest:literal) => {
        concat!(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/graph/",
            $rest
        )
    };
}

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route(route!("node/{node_id}"), get(node))
        .route(route!("branch/{node_id}"), get(branch))
}

/// `LABEL_OF` of `queries.ts`.
macro_rules! label_of {
    ($v:literal) => {
        concat!("[l IN labels(", $v, ") WHERE l <> 'Node'][0]")
    };
}

/// One half per direction: two pattern comprehensions with a relationship variable in one `RETURN`
/// give `[]` silently in this engine.
macro_rules! link_half {
    ($pattern:literal, $direction:literal) => {
        concat!(
            "CALL { WITH n OPTIONAL MATCH ",
            $pattern,
            " WHERE type(r) <> 'BELONGS_TO'
    RETURN collect(CASE WHEN r IS NULL THEN null ELSE {type: type(r), direction: '",
            $direction,
            "', ref: m.ref, title: coalesce(m.title, m.subject, m.key, m.id), props: properties(r)} END) AS ",
            $direction,
            "Links }"
        )
    };
}

const GET_NODE: &str = concat!(
    "MATCH (n:Node {project_id: $projectId, id: $id}) ",
    link_half!("(n)-[r]->(m)", "out"),
    " ",
    link_half!("(n)<-[r]-(m)", "in"),
    " RETURN n {.*, label: ",
    label_of!("n"),
    "} AS node, outLinks + inLinks AS links"
);

macro_rules! branch_node {
    ($v:literal) => {
        concat!(
            "{ref: ",
            $v,
            ".ref, label: ",
            label_of!($v),
            ", kind: ",
            $v,
            ".kind, title: coalesce(",
            $v,
            ".title, ",
            $v,
            ".subject, ",
            $v,
            ".key, ",
            $v,
            ".id), status: ",
            $v,
            ".status, date: ",
            $v,
            ".date, sha: ",
            $v,
            ".sha}"
        )
    };
}

const BRANCH_START: &str = concat!(
    "MATCH (start:Node {project_id: $projectId, id: $id}) WITH start AS found RETURN id(found) AS nid, ",
    branch_node!("found"),
    " AS node"
);

macro_rules! branch_level {
    ($step:literal) => {
        concat!(
            "UNWIND $frontier AS i MATCH (a:Node {project_id: $projectId, id: i})",
            $step,
            "(x) WITH x AS found, r AS link RETURN id(found) AS xid, id(link) AS rid, ",
            branch_node!("found"),
            " AS node, {from: startNode(link).ref, to: endNode(link).ref, type: type(link), status: link.status, reviewNeeded: coalesce(link.review_needed, false)} AS edge"
        )
    };
}

/// Upwards (the document relations) and then downwards (also the code and the commits).
const BRANCH_LEVELS: [&str; 2] = [
    branch_level!(
        "-[r:EVOLVES_FROM|ARCHITECTS|IMPLEMENTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY]->"
    ),
    branch_level!(
        "<-[r:EVOLVES_FROM|ARCHITECTS|IMPLEMENTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY|GOVERNED_BY|RESOLVES]-"
    ),
];

const PROJECT_VERSION: &str = "MATCH (p:Project {id: $projectId}) RETURN p.updated_at AS version";

const MAX_DEPTH: usize = 25;
/// A branch takes several queries; if a publication lands in between, it is walked again.
const BRANCH_ATTEMPTS: usize = 3;
#[derive(Deserialize)]
struct NodePath {
    node_id: String,
}

/// A string parameter as `cleanParam` leaves it: a NUL makes the query fail.
fn text(value: &str) -> FalkorValue {
    FalkorValue::String(value.replace('\0', ""))
}

async fn rows(
    state: &AppState,
    access: &ProjectAccess,
    cypher: &str,
    params: Vec<(&str, FalkorValue)>,
) -> Result<Vec<Vec<Value>>, ApiError> {
    state
        .graph_rows(&access.graph_project_id, cypher, params)
        .await
}

/// The columns of a row, or a 500 if the query returned another number of them.
fn columns<const N: usize>(row: Vec<Value>) -> Result<[Value; N], ApiError> {
    row.try_into()
        .map_err(|_| ApiError::internal("the graph query returned other columns"))
}

/// `getNode` of the store: `{node, links}`, or `None` if there is no such node.
async fn node_detail(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let found = rows(state, access, GET_NODE, vec![("id", text(id))]).await?;
    let Some(row) = found.into_iter().next() else {
        return Ok(None);
    };
    let [mut node, links] = columns(row)?;
    // `mirrorPathFor` of `packages/core/src/graph/paths.ts`.
    let mirror = format!(
        ".prdm/remote/docs/{}.md",
        node["id"].as_str().unwrap_or_default()
    );
    if let Some(node) = node.as_object_mut() {
        node.insert("mirrorPath".into(), mirror.into());
    }
    Ok(Some(json!({ "node": node, "links": links })))
}

/// Values by numeric id in the order they were first seen, like a JavaScript `Map`.
#[derive(Default)]
struct ById {
    index: HashMap<i64, usize>,
    values: Vec<Value>,
}

impl ById {
    fn set(&mut self, id: &Value, value: Value) {
        let id = id.as_i64().unwrap_or_default();
        if let Some(&at) = self.index.get(&id) {
            self.values[at] = value;
        } else {
            self.index.insert(id, self.values.len());
            self.values.push(value);
        }
    }
}

struct Subgraph {
    nodes: Vec<Value>,
    edges: Vec<Value>,
}

async fn walk(state: &AppState, access: &ProjectAccess, id: &str) -> Result<Subgraph, ApiError> {
    let (mut nodes, mut edges) = (ById::default(), ById::default());
    let start = rows(state, access, BRANCH_START, vec![("id", text(id))]).await?;
    if let Some(row) = start.into_iter().next() {
        let [nid, node] = columns(row)?;
        nodes.set(&nid, node);
        for level in BRANCH_LEVELS {
            // CodeRef and Commit are leaves: only `:Node`s (ref = id) are expanded further.
            let mut seen = HashSet::from([id.to_owned()]);
            let mut frontier = vec![id.to_owned()];
            for _ in 0..MAX_DEPTH {
                if frontier.is_empty() {
                    break;
                }
                let param = FalkorValue::Array(frontier.iter().map(|id| text(id)).collect());
                frontier = Vec::new();
                for row in rows(state, access, level, vec![("frontier", param)]).await? {
                    let [xid, rid, node, edge] = columns(row)?;
                    if let Some(next) = node["ref"].as_str() {
                        if seen.insert(next.to_owned()) {
                            frontier.push(next.to_owned());
                        }
                    }
                    nodes.set(&xid, node);
                    edges.set(&rid, edge);
                }
            }
        }
    }
    Ok(Subgraph {
        nodes: nodes.values,
        edges: edges.values,
    })
}

async fn version(state: &AppState, access: &ProjectAccess) -> Result<Option<Value>, ApiError> {
    let found = rows(state, access, PROJECT_VERSION, Vec::new()).await?;
    Ok(found
        .into_iter()
        .next()
        .and_then(|row| row.into_iter().next()))
}

/// `branch` of the store. It has no nodes if there is no such node.
async fn subgraph_of(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Subgraph, ApiError> {
    let mut attempt = 1;
    loop {
        let before = version(state, access).await?;
        let subgraph = walk(state, access, id).await?;
        if attempt >= BRANCH_ATTEMPTS || before == version(state, access).await? {
            return Ok(subgraph);
        }
        attempt += 1;
    }
}

fn missing(id: &str) -> ApiError {
    ApiError::not_found_because(format!("{id} not found"))
}

async fn node(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(path): Path<NodePath>,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let id = path.node_id;
    node_detail(&state, &access, &id)
        .await?
        .map(Json)
        .ok_or_else(|| missing(&id))
}

async fn branch(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(path): Path<NodePath>,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let id = path.node_id;
    let subgraph = subgraph_of(&state, &access, &id).await?;
    if subgraph.nodes.is_empty() {
        return Err(missing(&id));
    }
    Ok(Json(
        json!({ "nodes": subgraph.nodes, "edges": subgraph.edges }),
    ))
}
