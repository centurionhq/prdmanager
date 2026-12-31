//! Reads of the graph other than the full one (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].
//! The routes and their Cypher are those of `packages/server/src/api/graph.ts` and
//! `packages/core/src/graph/falkor`.

use std::{
    cmp::Ordering,
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use falkordb::FalkorValue;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::ProjectAccess,
    error::ApiError,
    permissions::Action,
    query::{invalid, Query},
    state::AppState,
};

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
        .route(route!("full"), get(full))
        .route(route!("tree"), get(tree))
        .route(route!("search"), get(search))
        .route(route!("work-orders"), get(work_orders))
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

/// `FULL_GRAPH` of `packages/core/src/graph/falkor/queries.ts`, with its projection written out.
const FULL_GRAPH: &str = concat!(
    "CALL { MATCH (n) WHERE (n:Node OR n:CodeRef OR n:Commit) AND n.project_id = $projectId RETURN collect(n) AS ns }
  CALL {
    MATCH (a)-[r:EVOLVES_FROM|ARCHITECTS|IMPLEMENTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY|GOVERNED_BY|RESOLVES]->(b)
    WHERE a.project_id = $projectId AND b.project_id = $projectId
    RETURN collect(r) AS rs
  }
  RETURN [n IN ns | ",
    branch_node!("n"),
    "] AS nodes,
         [r IN rs | {from: startNode(r).ref, to: endNode(r).ref, type: type(r), status: r.status, reviewNeeded: coalesce(r.review_needed, false)}] AS edges"
);

/// The features-only tree (`?scope=features`): without work orders, code or commits, which have no
/// documents below them.
const FEATURES_GRAPH: &str = concat!(
    "CALL { MATCH (n:Node) WHERE n.project_id = $projectId AND NOT n:WorkOrder RETURN collect(n) AS ns }
  CALL {
    MATCH (a:Node)-[r:EVOLVES_FROM|ARCHITECTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY]->(b:Node)
    WHERE a.project_id = $projectId AND b.project_id = $projectId AND NOT a:WorkOrder AND NOT b:WorkOrder
    RETURN collect(r) AS rs
  }
  RETURN [n IN ns | ",
    branch_node!("n"),
    "] AS nodes,
         [r IN rs | {from: startNode(r).ref, to: endNode(r).ref, type: type(r), status: r.status, reviewNeeded: coalesce(r.review_needed, false)}] AS edges"
);

const SEARCH: &str = concat!(
    "CALL db.idx.fulltext.queryNodes('Node', $query) YIELD node AS n, score
  WITH n, score WHERE n.project_id = $projectId AND (size($labels) = 0 OR any(l IN labels(n) WHERE l IN $labels))
  RETURN n.id AS id, ",
    label_of!("n"),
    " AS label, n.title AS title, n.status AS status, score
  ORDER BY score DESC LIMIT $limit"
);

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

/// `mirrorPathFor` of `packages/core/src/graph/paths.ts`.
fn mirror_path(id: &Value) -> Value {
    format!(".prdm/remote/docs/{}.md", id.as_str().unwrap_or_default()).into()
}

/// `getNode` of the store: `{node, links}`, or `None` if there is no such node.
pub(crate) async fn node_detail(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let found = rows(state, access, GET_NODE, vec![("id", text(id))]).await?;
    let Some(row) = found.into_iter().next() else {
        return Ok(None);
    };
    let [mut node, links] = columns(row)?;
    let mirror = mirror_path(&node["id"]);
    if let Some(node) = node.as_object_mut() {
        node.insert("mirrorPath".into(), mirror);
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

pub(crate) struct Subgraph {
    pub(crate) nodes: Vec<Value>,
    pub(crate) edges: Vec<Value>,
}

/// What `?scope=orders` walks downwards: everything but the governed code.
const ORDERS_DOWN: &str = branch_level!(
    "<-[r:EVOLVES_FROM|ARCHITECTS|IMPLEMENTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY|RESOLVES]-"
);

/// What `?scope=orders` adds to each work order of a branch.
const ORDER_FIELDS: &str = "UNWIND $ids AS i MATCH (n:WorkOrder {project_id: $projectId, id: i})
  RETURN n.id, n.assigned_to, n.archive_reason, n.completed_at, n.archived_at, n.resolved_by, n.commit_evidence";

async fn add_order_fields(
    state: &AppState,
    access: &ProjectAccess,
    nodes: &mut [Value],
) -> Result<(), ApiError> {
    let ids = nodes
        .iter()
        .filter(|node| node["label"] == "WorkOrder")
        .filter_map(|node| node["ref"].as_str().map(text))
        .collect();
    let found = rows(
        state,
        access,
        ORDER_FIELDS,
        vec![("ids", FalkorValue::Array(ids))],
    )
    .await?;
    for row in found {
        let [id, assigned_to, archive_reason, completed_at, archived_at, resolved_by, evidence] =
            columns(row)?;
        let node = nodes.iter_mut().find(|node| node["ref"] == id);
        if let Some(node) = node.and_then(Value::as_object_mut) {
            node.insert("assignedTo".into(), assigned_to);
            node.insert("archiveReason".into(), archive_reason);
            node.insert("completedAt".into(), completed_at);
            node.insert("archivedAt".into(), archived_at);
            node.insert("resolvedBy".into(), resolved_by);
            node.insert("commitEvidence".into(), evidence);
        }
    }
    Ok(())
}

async fn walk(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
    levels: [&str; 2],
) -> Result<Subgraph, ApiError> {
    let (mut nodes, mut edges) = (ById::default(), ById::default());
    let start = rows(state, access, BRANCH_START, vec![("id", text(id))]).await?;
    if let Some(row) = start.into_iter().next() {
        let [nid, node] = columns(row)?;
        nodes.set(&nid, node);
        for level in levels {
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
pub(crate) async fn subgraph_of(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Subgraph, ApiError> {
    subgraph_with(state, access, id, false).await
}

async fn subgraph_with(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
    orders: bool,
) -> Result<Subgraph, ApiError> {
    let levels = if orders {
        [BRANCH_LEVELS[0], ORDERS_DOWN]
    } else {
        BRANCH_LEVELS
    };
    let mut attempt = 1;
    loop {
        let before = version(state, access).await?;
        let mut subgraph = walk(state, access, id, levels).await?;
        if orders {
            add_order_fields(state, access, &mut subgraph.nodes).await?;
        }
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
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let id = path.node_id;
    let orders = query.choice("scope", &["orders"])?.is_some();
    let subgraph = subgraph_with(&state, &access, &id, orders).await?;
    if subgraph.nodes.is_empty() {
        return Err(missing(&id));
    }
    Ok(Json(
        json!({ "nodes": subgraph.nodes, "edges": subgraph.edges }),
    ))
}

/// `ID_PATTERN` of the domain schema.
fn is_doc_id(id: &str) -> bool {
    let kinds = ["MRD", "PRD", "FR", "BC", "SDD", "ADR", "WO", "ART", "FB"];
    id.split_once('-').is_some_and(|(kind, number)| {
        kinds.contains(&kind)
            && (3..=9).contains(&number.len())
            && number.bytes().all(|byte| byte.is_ascii_digit())
    })
}

/// An optional `docId` of a query.
fn doc_id<'a>(query: &'a Query, name: &'a str) -> Result<Option<&'a str>, ApiError> {
    let value = query.text(name)?;
    if value.is_some_and(|value| !is_doc_id(value)) {
        return Err(invalid());
    }
    Ok(value)
}

/// The order of `String.prototype.localeCompare` in the default locale, for ASCII and the accented
/// letters of Latin-1: punctuation, digits, letters; then accents; then lowercase first.
pub(crate) fn locale_compare(a: &str, b: &str) -> Ordering {
    const PUNCTUATION: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    // Accented lowercase letters by accent, in the order the collation ranks the accents.
    const ACCENTS: [(&str, &str); 6] = [
        ("áéíóúý", "aeiouy"),
        ("àèìòù", "aeiou"),
        ("âêîôû", "aeiou"),
        ("å", "a"),
        ("äëïöüÿ", "aeiouy"),
        ("ãñõç", "anoc"),
    ];
    // (letter or symbol, accent, case) of every character, compared one level at a time.
    let key = |text: &str| {
        let mut levels = (Vec::new(), Vec::new(), Vec::new());
        for c in text.chars() {
            let lower = c.to_lowercase().next().unwrap_or(c);
            let (base, accent) = ACCENTS
                .iter()
                .zip(1_u8..)
                .find_map(|((accented, plain), rank)| {
                    let at = accented.chars().position(|a| a == lower)?;
                    Some((plain.chars().nth(at)?, rank))
                })
                .unwrap_or((lower, 0));
            let weight = match PUNCTUATION.chars().position(|p| p == base) {
                Some(at) => (0, u32::try_from(at).unwrap_or_default()),
                None if base.is_ascii_digit() => (1, u32::from(base)),
                None => (2, u32::from(base)),
            };
            levels.0.push(weight);
            levels.1.push(accent);
            levels.2.push(c != lower);
        }
        levels
    };
    key(a).cmp(&key(b))
}

/// `NODE_LABELS` of the domain schema: the labels of documents.
pub(crate) const NODE_LABELS: [&str; 5] =
    ["Feature", "Blueprint", "WorkOrder", "Artifact", "Feedback"];

/// `WORK_ORDER_STATUSES` of the domain schema.
pub(crate) const WORK_ORDER_STATUSES: [&str; 5] =
    ["pending", "in_progress", "done", "out_of_sync", "archived"];

/// `LABEL_ORDER` of `packages/core/src/graph/tree.ts`; the first five but commits and code are roots.
fn order_of(node: &Value) -> usize {
    const LABEL_ORDER: [&str; 7] = [
        "Feature",
        "Blueprint",
        "WorkOrder",
        "Commit",
        "CodeRef",
        "Artifact",
        "Feedback",
    ];
    LABEL_ORDER
        .iter()
        .position(|label| node["label"] == *label)
        .unwrap_or(LABEL_ORDER.len())
}

fn is_root_label(node: &Value) -> bool {
    NODE_LABELS.iter().any(|label| node["label"] == *label)
}

fn reference(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn tree_order(a: &Value, b: &Value) -> Ordering {
    order_of(a)
        .cmp(&order_of(b))
        .then_with(|| locale_compare(reference(&a["ref"]), reference(&b["ref"])))
}

/// The children of each node, already in order: the node and the edge that leads to it.
type Children<'a> = HashMap<&'a str, Vec<(&'a Value, &'a Value)>>;

fn visit<'a>(
    node: &'a Value,
    edge: Option<&Value>,
    children: &Children<'a>,
    rendered: &mut HashSet<&'a str>,
) -> Value {
    let id = reference(&node["ref"]);
    let repeated = !rendered.insert(id);
    let below: Vec<Value> = children
        .get(id)
        .filter(|_| !repeated)
        .into_iter()
        .flatten()
        .map(|&(child, edge)| visit(child, Some(edge), children, rendered))
        .collect();
    let of_edge = |name: &str| edge.map_or(Value::Null, |edge| edge[name].clone());
    json!({
        "ref": node["ref"],
        "label": node["label"],
        "kind": node["kind"],
        "title": node["title"],
        "status": node["status"],
        "via": of_edge("type"),
        "edgeStatus": of_edge("status"),
        "reviewNeeded": edge.is_some_and(|edge| edge["reviewNeeded"] == true),
        "repeated": repeated,
        "children": below,
    })
}

/// The first, in tree order, of the cycle reached by going up from `id`; `id` has a parent.
fn cycle_entry<'a>(
    id: &'a str,
    parents: &HashMap<&'a str, &'a str>,
    by_ref: &HashMap<&'a str, &'a Value>,
) -> Option<&'a Value> {
    let mut path = vec![id];
    let mut at = *parents.get(id)?;
    while !path.contains(&at) {
        path.push(at);
        at = parents.get(at)?;
    }
    let start = path.iter().position(|seen| *seen == at)?;
    path[start..]
        .iter()
        .filter_map(|id| by_ref.get(id).copied())
        .min_by(|a, b| tree_order(a, b))
}

/// `buildForest`: every edge points child -> parent, roots are document nodes without parents. Links
/// can form a cycle, which has no such node: each one left out is opened at one of its members.
pub(crate) fn build_forest(graph: &Subgraph) -> Vec<Value> {
    let by_ref: HashMap<&str, &Value> = graph
        .nodes
        .iter()
        .map(|node| (reference(&node["ref"]), node))
        .collect();
    let mut children = Children::new();
    let mut parents = HashMap::new();
    for edge in &graph.edges {
        let (from, to) = (reference(&edge["from"]), reference(&edge["to"]));
        let (Some(&child), true) = (by_ref.get(from), by_ref.contains_key(to)) else {
            continue;
        };
        parents.entry(from).or_insert(to);
        children.entry(to).or_default().push((child, edge));
    }
    for siblings in children.values_mut() {
        siblings.sort_by(|a, b| tree_order(a.0, b.0));
    }
    let mut roots: Vec<&Value> = graph
        .nodes
        .iter()
        .filter(|node| is_root_label(node) && !parents.contains_key(reference(&node["ref"])))
        .collect();
    roots.sort_by(|a, b| tree_order(a, b));
    let mut rendered = HashSet::new();
    let mut forest: Vec<Value> = roots
        .into_iter()
        .map(|root| visit(root, None, &children, &mut rendered))
        .collect();
    let mut documents: Vec<&Value> = graph
        .nodes
        .iter()
        .filter(|node| is_root_label(node))
        .collect();
    documents.sort_by(|a, b| tree_order(a, b));
    for node in documents {
        let id = reference(&node["ref"]);
        if rendered.contains(id) {
            continue;
        }
        if let Some(entry) = cycle_entry(id, &parents, &by_ref) {
            if !rendered.contains(reference(&entry["ref"])) {
                forest.push(visit(entry, None, &children, &mut rendered));
            }
        }
    }
    forest
}

pub(crate) async fn full_graph(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<Subgraph, ApiError> {
    graph_of(state, access, FULL_GRAPH).await
}

async fn graph_of(
    state: &AppState,
    access: &ProjectAccess,
    cypher: &str,
) -> Result<Subgraph, ApiError> {
    let found = rows(state, access, cypher, Vec::new()).await?;
    let mut graph = Subgraph {
        nodes: Vec::new(),
        edges: Vec::new(),
    };
    if let Some(row) = found.into_iter().next() {
        if let [Value::Array(nodes), Value::Array(edges)] = columns(row)? {
            graph = Subgraph { nodes, edges };
        }
    }
    Ok(graph)
}

/// `GET .../graph/full`.
async fn full(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let graph = full_graph(&state, &access).await?;
    Ok(Json(json!({ "nodes": graph.nodes, "edges": graph.edges })))
}

/// The nodes of the features-only tree; [`build_forest`] drops the edges that lose an end.
fn keep_documents(graph: &mut Subgraph) {
    graph.nodes.retain(|node| {
        ["Feature", "Blueprint", "Artifact", "Feedback"]
            .iter()
            .any(|label| node["label"] == *label)
    });
}

async fn tree(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let features = query.choice("scope", &["features"])?.is_some();
    let mut graph = match doc_id(&query, "root")? {
        None if features => graph_of(&state, &access, FEATURES_GRAPH).await?,
        None => full_graph(&state, &access).await?,
        Some(id) => {
            // An unknown root is a 404, not an empty tree.
            if node_detail(&state, &access, id).await?.is_none() {
                return Err(missing(id));
            }
            subgraph_of(&state, &access, id).await?
        }
    };
    if features {
        keep_documents(&mut graph);
    }
    Ok(Json(json!({ "forest": build_forest(&graph) })))
}

/// `extractQueryTerms` of `search-terms.ts`: words of three letters or digits or more, without
/// stopwords, at most 32.
fn query_terms(text: &str) -> Vec<String> {
    const MAX_TERMS: usize = 32;
    const STOPWORDS: &str = "the and for with that this from are was were have has not but you your our can will into about \
         los las del por para con una uno unos unas que como más pero sus ese esa esto este esta hay muy sin sobre \
         entre cuando donde también porque desde hasta ser son fue era han tiene tienen puede pueden";
    static WORD: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]{3,}").ok());
    let Some(word) = WORD.as_ref() else {
        return Vec::new();
    };
    let mut seen: HashSet<&str> = STOPWORDS.split_ascii_whitespace().collect();
    let lower = text.to_lowercase();
    word.find_iter(&lower)
        .map(|found| found.as_str())
        .filter(|term| seen.insert(term))
        .take(MAX_TERMS)
        .map(str::to_owned)
        .collect()
}

async fn search(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let q = query.string("q", 1, 300)?.ok_or_else(invalid)?;
    let label = query.choice("label", &NODE_LABELS)?;
    let limit = query.int("limit", 1, 100)?.unwrap_or(10);
    let results = search_hits(&state, &access, q, label, limit).await?;
    Ok(Json(json!({ "results": results })))
}

/// `search` of the store.
pub(crate) async fn search_hits(
    state: &AppState,
    access: &ProjectAccess,
    q: &str,
    label: Option<&str>,
    limit: i64,
) -> Result<Vec<Value>, ApiError> {
    let terms = query_terms(q);
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    // RediSearch syntax: `|` is OR; the terms are letters and digits only.
    let params = vec![
        ("query", text(&terms.join("|"))),
        (
            "labels",
            FalkorValue::Array(label.into_iter().map(text).collect()),
        ),
        ("limit", FalkorValue::I64(limit)),
    ];
    let mut results = Vec::new();
    for row in rows(state, access, SEARCH, params).await? {
        let [id, label, title, status, score] = columns(row)?;
        results.push(
            json!({ "id": id, "label": label, "title": title, "status": status, "score": score }),
        );
    }
    Ok(results)
}

/// The filters of `workOrdersQuerySchema`, without the status.
#[derive(Default)]
struct WorkOrderFilter<'a> {
    blueprint: Option<&'a str>,
    actor_kind: Option<&'a str>,
    assigned_to: Option<&'a str>,
    q: Option<&'a str>,
}

/// The `WHERE` of `queryWorkOrdersCypher`. Only the active filters are written: this engine does not
/// short-circuit `$p IS NULL OR <pattern>`, so an unused filter would still be evaluated per row.
fn work_order_where(wo: &str, filter: &WorkOrderFilter, status: Option<&str>) -> String {
    let blueprints =
        format!("[({wo})-[:IMPLEMENTS]->(x:Blueprint {{project_id: $projectId}}) | x.id]");
    let mut conditions = vec!["true".to_owned()];
    if filter.blueprint.is_some() {
        conditions.push(format!("$blueprint IN {blueprints}"));
    }
    if filter.assigned_to.is_some() {
        conditions.push(format!("{wo}.assigned_to = $assignedTo"));
    }
    match filter.actor_kind {
        Some("unassigned") => {
            conditions.push(format!(
                "({wo}.assigned_to IS NULL OR {wo}.assigned_to = '')"
            ));
        }
        Some("agent") => conditions.push(format!("{wo}.assigned_to STARTS WITH 'agent:'")),
        Some("dev") => conditions.push(format!("{wo}.assigned_to STARTS WITH 'dev:'")),
        _ => {}
    }
    if filter.q.is_some() {
        conditions.push(format!(
            "(toLower({wo}.id) CONTAINS $q OR toLower(coalesce({wo}.title, '')) CONTAINS $q
        OR toLower(coalesce({wo}.assigned_to, '')) CONTAINS $q OR any(y IN {blueprints} WHERE toLower(y) CONTAINS $q))"
        ));
    }
    // The status filter, or what is left out without one.
    if let Some(status) = status {
        conditions.push(format!("{wo}.status {status}"));
    }
    conditions.join(" AND ")
}

/// The page, its total and the counts per status (which ignore the status filter).
fn work_orders_cypher(filter: &WorkOrderFilter, by_status: bool) -> String {
    let status = Some(if by_status {
        "= $status"
    } else {
        "<> 'archived'"
    });
    let page = work_order_where("wo", filter, status);
    let total = work_order_where("w2", filter, status);
    let counted = work_order_where("w3", filter, None);
    format!(
        "CALL {{
    MATCH (wo:WorkOrder {{project_id: $projectId}}) WHERE {page}
    WITH wo ORDER BY wo.id SKIP $offset LIMIT $limit
    OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(bp:Blueprint {{project_id: $projectId}})
    WITH wo, bp ORDER BY bp.id
    WITH wo, collect(bp.id) AS blueprints
    ORDER BY wo.id
    RETURN collect({{id: wo.id, title: wo.title, status: wo.status, assignedTo: wo.assigned_to, sourcePath: wo.source_path, blueprints: blueprints}}) AS items
  }}
  CALL {{
    MATCH (w2:WorkOrder {{project_id: $projectId}}) WHERE {total}
    RETURN count(w2) AS total
  }}
  CALL {{
    MATCH (w3:WorkOrder {{project_id: $projectId}}) WHERE {counted}
    RETURN sum(CASE WHEN w3.status <> 'archived' THEN 1 ELSE 0 END) AS all,
           sum(CASE WHEN w3.status = 'pending' THEN 1 ELSE 0 END) AS pending,
           sum(CASE WHEN w3.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress,
           sum(CASE WHEN w3.status = 'out_of_sync' THEN 1 ELSE 0 END) AS out_of_sync,
           sum(CASE WHEN w3.status = 'done' THEN 1 ELSE 0 END) AS done,
           sum(CASE WHEN w3.status = 'archived' THEN 1 ELSE 0 END) AS archived
  }}
  RETURN items, total,
         {{all: all, pending: pending, in_progress: in_progress, out_of_sync: out_of_sync, done: done, archived: archived}} AS statusCounts"
    )
}

/// `sum` gives floats, which JavaScript writes as integers.
#[allow(clippy::cast_possible_truncation)]
fn integers(mut counts: Value) -> Value {
    if let Some(counts) = counts.as_object_mut() {
        for count in counts.values_mut() {
            *count = count.as_f64().map_or(0, |count| count as i64).into();
        }
    }
    counts
}

async fn work_orders(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let status = query.choice("status", &WORK_ORDER_STATUSES)?;
    let filter = WorkOrderFilter {
        blueprint: doc_id(&query, "blueprint")?,
        actor_kind: query.choice("actorKind", &["agent", "dev", "unassigned"])?,
        assigned_to: query.string("assignedTo", 1, 200)?,
        q: query.string("q", 1, 300)?,
    };
    let limit = query.int("limit", 1, 200)?.unwrap_or(25);
    let offset = query.int("offset", 0, i64::MAX)?.unwrap_or(0);

    let lower_q = filter.q.map(str::to_lowercase);
    let mut params = vec![
        ("limit", FalkorValue::I64(limit)),
        ("offset", FalkorValue::I64(offset)),
    ];
    for (name, value) in [
        ("status", status),
        ("blueprint", filter.blueprint),
        ("assignedTo", filter.assigned_to),
        ("q", lower_q.as_deref()),
    ] {
        if let Some(value) = value {
            params.push((name, text(value)));
        }
    }
    let cypher = work_orders_cypher(&filter, status.is_some());
    let found = rows(&state, &access, &cypher, params).await?;
    let Some(row) = found.into_iter().next() else {
        return Ok(Json(json!({
            "items": [],
            "total": 0,
            "statusCounts": { "all": 0, "pending": 0, "in_progress": 0, "out_of_sync": 0, "done": 0, "archived": 0 },
        })));
    };
    let [mut items, total, counts] = columns(row)?;
    for item in items.as_array_mut().into_iter().flatten() {
        let mirror = mirror_path(&item["id"]);
        if let Some(item) = item.as_object_mut() {
            item.insert("mirrorPath".into(), mirror);
        }
    }
    Ok(Json(
        json!({ "items": items, "total": total, "statusCounts": integers(counts) }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refs_are_sorted_as_node_sorts_them() {
        // `[...].sort((a, b) => a.localeCompare(b))` on Node 24.
        let node = [
            "a_b", "a-b", "a.ts", "a/b", "a1", "a10", "a2", "ab", "aB", "Ab", "áb", "an", "añ",
            "ao", "b", "B",
        ];
        let mut sorted = node;
        sorted.reverse();
        sorted.sort_by(|a, b| locale_compare(a, b));
        assert_eq!(sorted, node);
    }

    #[test]
    fn a_cycle_of_links_stays_in_the_tree() {
        // A case justified by a feedback that informs its own PRD: no node of the three lacks a parent.
        let node = |id: &str, label: &str| json!({ "ref": id, "label": label });
        let edge = |from: &str, to: &str| json!({ "from": from, "to": to, "type": "X" });
        let graph = Subgraph {
            nodes: vec![
                node("BC-001", "Feature"),
                node("FB-001", "Feedback"),
                node("FR-001", "Feature"),
                node("PRD-001", "Feature"),
            ],
            edges: vec![
                edge("BC-001", "FB-001"),
                edge("FB-001", "PRD-001"),
                edge("PRD-001", "BC-001"),
                edge("FR-001", "PRD-001"),
            ],
        };
        let forest = build_forest(&graph);
        // It is opened at the first of the cycle, not at what hangs from it.
        assert_eq!(forest.len(), 1);
        assert_eq!(forest[0]["ref"], "BC-001");
        let prd = &forest[0]["children"][0];
        assert_eq!(prd["ref"], "PRD-001");
        assert_eq!(prd["children"][0]["ref"], "FR-001");
        assert_eq!(prd["children"][1]["ref"], "FB-001");
        assert_eq!(prd["children"][1]["children"][0]["repeated"], true);
    }
}
