//! The read and drift tools of one project, with the outputs of `packages/mcp/src/tools-read.ts`,
//! `tools-authoring.ts` and `tools-drift.ts` (remote profile).

use chrono::Utc;
use rmcp::model::{CallToolResult, ContentBlock};
use serde_json::{json, Map, Value};

use super::{
    native,
    tools::{json_result, text_result},
};
use crate::{
    auth::ProjectAccess,
    derived,
    engine::{self, Project},
    error::ApiError,
    graph_reads,
    rules::{
        drift::{IssueKind, Severity},
        drift_summary::{summarize, Options, Report, MAX_BYTES, MAX_ISSUE_PAGE_LIMIT},
        lifecycle::{check_lifecycle, Mode},
        lifecycle_attribution::attribute_issue,
        lifecycle_station::{derive_line_board, FeatureLine, Station},
        metrics::age_days,
    },
    state::AppState,
    store::documents,
    sync, writes,
};

#[derive(Clone, Copy)]
pub(super) enum Format {
    Text,
    Json,
    Mermaid,
}

/// A call of a tool served here, with arguments its schema takes.
pub(super) enum Read<'a> {
    Node(&'a str),
    Search {
        query: &'a str,
        label: Option<&'a str>,
        limit: i64,
    },
    Branch(&'a str, Format),
    Tree(Format),
    WorkOrders {
        status: Option<&'a str>,
        blueprint: Option<&'a str>,
    },
    Metrics,
    Closure(&'a str),
    Drift(Options),
    // Served only with `PRDM_GATEWAY_ROUTES`.
    Project,
    Context(&'a str),
    Triage(&'a str),
    ImpactsDrift(&'a str),
}

/// The value of an argument: `Ok(None)` if absent, `Err` if the schema would refuse it.
fn optional<'a, T>(
    arguments: &'a Map<String, Value>,
    name: &str,
    read: impl Fn(&'a Value) -> Option<T>,
) -> Result<Option<T>, ()> {
    arguments
        .get(name)
        .map(|value| read(value).ok_or(()))
        .transpose()
}

pub(super) fn is_doc_id(value: &str) -> bool {
    value.split_once('-').is_some_and(|(kind, digits)| {
        ["MRD", "PRD", "FR", "BC", "SDD", "ADR", "WO", "ART", "FB"].contains(&kind)
            && (3..=9).contains(&digits.len())
            && digits.bytes().all(|b| b.is_ascii_digit())
    })
}

fn doc_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| is_doc_id(id))
}

/// A string of 1 to `max` UTF-16 units.
fn bounded(value: &Value, max: usize) -> Option<&str> {
    value
        .as_str()
        .filter(|text| (1..=max).contains(&text.encode_utf16().count()))
}

fn one_of<'a>(value: &'a Value, choices: &[&str]) -> Option<&'a str> {
    value.as_str().filter(|text| choices.contains(text))
}

fn within(value: &Value, min: i64, max: i64) -> Option<i64> {
    value.as_i64().filter(|n| (min..=max).contains(n))
}

fn format(arguments: &Map<String, Value>) -> Result<Format, ()> {
    let format = optional(arguments, "format", |v| match v.as_str()? {
        "text" => Some(Format::Text),
        "json" => Some(Format::Json),
        "mermaid" => Some(Format::Mermaid),
        _ => None,
    })?;
    Ok(format.unwrap_or(Format::Text))
}

fn drift_options(arguments: &Map<String, Value>) -> Result<Options, ()> {
    let count = |value: &Value| value.as_u64().and_then(|n| usize::try_from(n).ok());
    Ok(Options {
        kind: optional(arguments, "kind", |v| {
            serde_json::from_value::<IssueKind>(v.clone())
                .ok()
                .filter(|kind| *kind != IssueKind::Unknown)
        })?,
        severity: optional(arguments, "severity", |v| {
            serde_json::from_value::<Severity>(one_of(v, &["error", "warning"])?.into()).ok()
        })?,
        limit: optional(arguments, "limit", |v| {
            count(v).filter(|n| (1..=MAX_ISSUE_PAGE_LIMIT).contains(n))
        })?,
        offset: optional(arguments, "offset", count)?,
    })
}

/// `None` for a tool not served here, or arguments it would refuse: Node answers those.
pub(super) fn parse<'a>(
    name: &str,
    arguments: Option<&'a Map<String, Value>>,
    native: bool,
) -> Option<Read<'a>> {
    let arguments = arguments?;
    let required = |name: &str| arguments.get(name);
    let read = || -> Result<Option<Read<'a>>, ()> {
        Ok(match name {
            "get_node" => required("id").and_then(doc_id).map(Read::Node),
            "search_nodes" => {
                let Some(query) = required("query").and_then(|v| bounded(v, 300)) else {
                    return Err(());
                };
                Some(Read::Search {
                    query,
                    label: optional(arguments, "label", |v| one_of(v, &graph_reads::NODE_LABELS))?,
                    limit: optional(arguments, "limit", |v| within(v, 1, 100))?.unwrap_or(10),
                })
            }
            "get_feature_branch" => match required("id").and_then(doc_id) {
                Some(id) => Some(Read::Branch(id, format(arguments)?)),
                None => None,
            },
            "get_feature_tree" => Some(Read::Tree(format(arguments)?)),
            "list_work_orders" => Some(Read::WorkOrders {
                status: optional(arguments, "status", |v| {
                    one_of(v, &graph_reads::WORK_ORDER_STATUSES)
                })?,
                blueprint: optional(arguments, "blueprint_id", doc_id)?,
            }),
            "get_metrics" => Some(Read::Metrics),
            "get_closure_readiness" => required("feature_id").and_then(doc_id).map(Read::Closure),
            "get_drift_report" => Some(Read::Drift(drift_options(arguments)?)),
            "get_project" if native => Some(Read::Project),
            "get_work_order_context" if native => {
                required("id").and_then(doc_id).map(Read::Context)
            }
            "triage_feedback" if native => required("text")
                .and_then(|v| bounded(v, 20_000))
                .map(Read::Triage),
            "get_impacts_paths_drift" if native => required("blueprint_id")
                .and_then(doc_id)
                .map(Read::ImpactsDrift),
            _ => None,
        })
    };
    read().ok().flatten()
}

/// `errorResult`: what a tool answers when the request does not hold.
fn failed(message: String) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(message)])
}

/// `recover()`: publishes the graph if a write left it behind. A failure is logged and the read goes
/// on, as in Node.
async fn recover(state: &AppState, project: &Project) -> Result<(), ApiError> {
    let publisher = state.publisher()?;
    if let Err(error) = engine::project_if_dirty(state.pool(), &publisher, project).await {
        tracing::error!(%error, "graph projection failed, will retry");
    }
    Ok(())
}

pub(super) async fn run(
    state: &AppState,
    access: &ProjectAccess,
    read: Read<'_>,
) -> Result<CallToolResult, ApiError> {
    // `get_drift_report` reads what is stored: it neither recovers nor recomputes.
    if let Read::Drift(options) = read {
        return drift_report(state, access, options).await;
    }
    let project = derived::project(state, &access.org_id, &access.project_id).await?;
    recover(state, &project).await?;
    match read {
        Read::Node(id) => node(state, access, &project, id).await,
        Read::Search {
            query,
            label,
            limit,
        } => {
            let results = graph_reads::search_hits(state, access, query, label, limit).await?;
            json_result(json!({ "results": results }))
        }
        Read::Branch(id, format) => {
            let graph = graph_reads::subgraph_of(state, access, id).await?;
            if graph.nodes.is_empty() {
                return Ok(failed(format!("node {id} not found")));
            }
            subgraph(&graph, format)
        }
        Read::Tree(format) => subgraph(&graph_reads::full_graph(state, access).await?, format),
        Read::WorkOrders { status, blueprint } => {
            work_orders(state, access, status, blueprint).await
        }
        Read::Metrics => json_result(derived::metrics(state, &project).await?),
        Read::Closure(id) => {
            let readiness = derived::readiness(state, &project, id).await?;
            json_result(serde_json::to_value(readiness).map_err(ApiError::internal)?)
        }
        Read::Drift(options) => drift_report(state, access, options).await,
        Read::Project => json_result(project_summary_of(state, access, &project).await?),
        Read::Context(id) => match work_order_context(state, access, id).await? {
            Some((context, _)) => json_result(context),
            None => Ok(failed(format!("work order {id} not found"))),
        },
        Read::Triage(text) => json_result(writes::triage_text(state, access, text).await?),
        Read::ImpactsDrift(id) => json_result(
            sync::impacts_paths_drift(state, access, id)
                .await?
                .unwrap_or_else(|| json!({ "found": false })),
        ),
    }
}

/// The context of a work order and the ids of the features above it.
pub(super) async fn work_order_context(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Option<(Value, Vec<String>)>, ApiError> {
    writes::work_order_context(state, access, id).await
}

/// Whether this call is of the context of a work order with designs to index.
pub(super) async fn needs_designs(
    state: &AppState,
    access: &ProjectAccess,
    body: &[u8],
) -> Result<bool, ApiError> {
    let message: Value = serde_json::from_slice(body).unwrap_or_default();
    let params = &message["params"];
    let order = params["arguments"]["id"]
        .as_str()
        .filter(|id| is_doc_id(id));
    let (Some("get_work_order_context"), Some(id)) = (params["name"].as_str(), order) else {
        return Ok(false);
    };
    match work_order_context(state, access, id).await? {
        Some((_, lineage)) => writes::has_designs(state, access, &lineage).await,
        None => Ok(false),
    }
}

/// `getNode` of the store, for the resource of a node.
pub(super) async fn stored_node(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let project = derived::project(state, &access.org_id, &access.project_id).await?;
    recover(state, &project).await?;
    graph_reads::node_detail(state, access, id).await
}

pub(super) async fn project_summary(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<Value, ApiError> {
    let project = derived::project(state, &access.org_id, &access.project_id).await?;
    recover(state, &project).await?;
    project_summary_of(state, access, &project).await
}

/// `buildProjectSummary`.
async fn project_summary_of(
    state: &AppState,
    access: &ProjectAccess,
    project: &Project,
) -> Result<Value, ApiError> {
    let shared = &*native::SHARED;
    let _permit = derived::permit().await?;
    let docs = derived::scan(state, project).await?.docs;
    let mut counts: Map<String, Value> = shared["docKinds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|kind| Some((kind.as_str()?.to_owned(), json!(0))))
        .collect();
    for doc in &docs {
        if let Some(count) = counts.get_mut(doc.kind()) {
            *count = json!(count.as_u64().unwrap_or_default() + 1);
        }
    }
    let mut tx = state.tenant(&project.org_id).await?;
    let mut by_state = json!({ "draft": 0, "in_review": 0, "published": 0, "archived": 0 });
    for document in documents::list(&mut tx, project.id).await? {
        let slot = &mut by_state[document.workflow_state.as_str()];
        *slot = json!(slot.as_u64().unwrap_or_default() + 1);
    }
    let set: Option<Value> =
        sqlx::query_scalar("SELECT settings->'folders' FROM projects WHERE id = $1")
            .bind(project.id)
            .fetch_one(&mut *tx)
            .await?;
    let mut folders = shared["defaultFolders"].clone();
    for (kind, folder) in set
        .as_ref()
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
    {
        if folders.get(kind).is_some() {
            folders[kind] = folder.clone();
        }
    }
    let open = by_state["draft"].as_u64().unwrap_or_default()
        + by_state["in_review"].as_u64().unwrap_or_default();
    Ok(json!({
        "id": access.graph_project_id,
        "name": project.name,
        "folders": folders,
        "lifecycle": shared["lifecycle"],
        "counts": counts,
        "openDrafts": open,
        "byWorkflowState": by_state,
        "draftableKinds": shared["draftableKinds"],
    }))
}

async fn drift_report(
    state: &AppState,
    access: &ProjectAccess,
    options: Options,
) -> Result<CallToolResult, ApiError> {
    let mut tx = state.tenant(&access.org_id).await?;
    let stored: Option<Option<Value>> = sqlx::query_scalar(
        "SELECT last_report FROM project_code_state WHERE project_id = $1::uuid",
    )
    .bind(&access.project_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(stored) = stored.flatten().filter(|report| !report.is_null()) else {
        return json_result(json!({ "hasReport": false }));
    };
    let report: Report = serde_json::from_value(stored).map_err(ApiError::internal)?;
    capped(&report, options)
}

/// `cappedJsonResult`: the largest page of issues whose envelope fits in [`MAX_BYTES`].
fn capped(report: &Report, options: Options) -> Result<CallToolResult, ApiError> {
    let page = |limit: Option<usize>| -> Result<(usize, Value, bool), ApiError> {
        let summary = summarize(report, Options { limit, ..options });
        let data = serde_json::to_value(&summary).map_err(ApiError::internal)?;
        let text = serde_json::to_string_pretty(&data).map_err(ApiError::internal)?;
        let envelope =
            json!({ "content": [{ "type": "text", "text": text }], "structuredContent": data });
        let fits = envelope.to_string().len() <= MAX_BYTES;
        Ok((summary.issues.limit, data, fits))
    };
    let (size, data, fits) = page(options.limit)?;
    if fits {
        return json_result(data);
    }
    let (mut low, mut high, mut best) = (1, size - 1, None);
    while low <= high {
        let middle = usize::midpoint(low, high);
        let (_, data, fits) = page(Some(middle))?;
        if fits {
            best = Some(data);
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    match best {
        Some(data) => json_result(data),
        None => Ok(failed(format!(
            "Result exceeds the {MAX_BYTES}-byte limit even with a single row (page size {size}); narrow the query."
        ))),
    }
}

/// A draft or a document in review is not in the graph: it comes from the documents.
async fn unpublished(
    state: &AppState,
    project: &Project,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    let mut tx = state.tenant(&project.org_id).await?;
    let Some(document) = documents::find(&mut tx, project.id, id).await? else {
        return Ok(None);
    };
    let version = documents::latest_version(&mut tx, document.id).await?;
    let label = match document.kind.as_str() {
        "SDD" | "ADR" => "Blueprint",
        "WO" => "WorkOrder",
        "ART" => "Artifact",
        "FB" => "Feedback",
        _ => "Feature",
    };
    Ok(Some(json!({
        "node": {
            "id": document.doc_id,
            "label": label,
            "kind": document.kind,
            "title": document.title,
            "status": document.workflow_state,
            "body": version.map(|v| v.rendered_markdown).unwrap_or_default(),
            "tags": [],
            "source_path": document.source_path,
            "mirrorPath": format!(".prdm/remote/docs/{}.md", document.doc_id),
            "created_at": null,
            "workflowState": document.workflow_state,
            "indexed": false,
        },
        "links": [],
    })))
}

fn board_station(lines: &[FeatureLine], id: &str) -> Option<Station> {
    lines.iter().find_map(|line| {
        (line.id == id)
            .then_some(line.station)
            .or_else(|| board_station(&line.children, id))
    })
}

fn station_after(station: Station) -> Option<Station> {
    match station {
        Station::Entrada => Some(Station::CasoNegocio),
        Station::CasoNegocio => Some(Station::Producto),
        Station::Producto => Some(Station::DisenoTecnico),
        Station::DisenoTecnico => Some(Station::Planificacion),
        Station::Planificacion => Some(Station::Construccion),
        Station::Construccion => Some(Station::Entregado),
        Station::Entregado => None,
    }
}

/// `promotionFor`: what a document still needs before it passes its station.
async fn promotion(state: &AppState, project: &Project, id: &str) -> Result<Value, ApiError> {
    let _permit = derived::permit().await?;
    let docs = derived::scan(state, project).await?.docs;
    let mut blocking = Vec::new();
    let mut earliest: Option<Station> = None;
    for issue in check_lifecycle(&docs, &project.grandfathered, Mode::Publish) {
        if issue.node_id != id {
            continue;
        }
        let attribution = attribute_issue(&issue, &docs);
        if issue.severity != Severity::Error && !attribution.stops_line {
            continue;
        }
        earliest = [earliest, attribution.station].into_iter().flatten().min();
        blocking.push(
            json!({ "code": issue.kind, "message": issue.message, "station": attribution.station }),
        );
    }
    let next = earliest
        .or_else(|| board_station(&derive_line_board(&docs).features, id).and_then(station_after));
    Ok(json!({ "blocking": blocking, "nextStation": next }))
}

async fn node(
    state: &AppState,
    access: &ProjectAccess,
    project: &Project,
    id: &str,
) -> Result<CallToolResult, ApiError> {
    let found = match graph_reads::node_detail(state, access, id).await? {
        Some(node) => Some(node),
        None => unpublished(state, project, id).await?,
    };
    let Some(mut node) = found else {
        return Ok(failed(format!("node {id} not found")));
    };
    node["promotion"] = promotion(state, project, id).await?;
    json_result(node)
}

async fn work_orders(
    state: &AppState,
    access: &ProjectAccess,
    status: Option<&str>,
    blueprint: Option<&str>,
) -> Result<CallToolResult, ApiError> {
    // `LIST_WORK_ORDERS`; only the active filters are written.
    let mut filters = vec!["true"];
    if status.is_some() {
        filters.push("wo.status = $status");
    }
    if blueprint.is_some() {
        filters.push(
            "$blueprint IN [(wo)-[:IMPLEMENTS]->(x:Blueprint {project_id: $projectId}) | x.id]",
        );
    }
    let cypher = format!(
        "MATCH (wo:WorkOrder {{project_id: $projectId}}) WHERE {}
  OPTIONAL MATCH (c:Commit {{project_id: $projectId}})-[:RESOLVES]->(wo)
  WITH wo, c ORDER BY c.date DESC, c.sha DESC
  WITH wo, collect(c.sha) AS landed
  OPTIONAL MATCH (wo)-[:IMPLEMENTS]->(b:Blueprint {{project_id: $projectId}})
  WITH wo, landed, b ORDER BY b.id
  WITH wo, landed, collect(b.id) AS blueprints
  RETURN wo.id AS id, wo.title, wo.status, wo.assigned_to, wo.source_path, wo.created_at, wo.claimed_at,
         landed[0], blueprints
  ORDER BY id",
        filters.join(" AND ")
    );
    let params: Vec<(&str, falkordb::FalkorValue)> = [("status", status), ("blueprint", blueprint)]
        .into_iter()
        .filter_map(|(name, value)| Some((name, falkordb::FalkorValue::String(value?.to_owned()))))
        .collect();
    let rows = state
        .graph_rows(&access.graph_project_id, &cypher, params)
        .await?;
    let now = Utc::now();
    let keys = [
        "id",
        "title",
        "status",
        "assignedTo",
        "sourcePath",
        "createdAt",
        "claimedAt",
        "landedCommitSha",
        "blueprints",
    ];
    let results: Vec<Value> = rows
        .into_iter()
        .map(|row| {
            let mut item: Map<String, Value> =
                keys.iter().map(|key| (*key).to_owned()).zip(row).collect();
            let id = item.get("id").and_then(Value::as_str).unwrap_or_default();
            let mirror = format!(".prdm/remote/docs/{id}.md");
            let age = age_days(item.get("createdAt").and_then(Value::as_str), now);
            item.insert("mirrorPath".into(), mirror.into());
            item.insert("ageDays".into(), age.into());
            Value::Object(item)
        })
        .collect();
    json_result(json!({ "results": results }))
}

fn subgraph(graph: &graph_reads::Subgraph, format: Format) -> Result<CallToolResult, ApiError> {
    Ok(match format {
        Format::Json => return json_result(json!({ "nodes": graph.nodes, "edges": graph.edges })),
        Format::Text => text_result(render_text(&graph_reads::build_forest(graph))),
        Format::Mermaid => text_result(render_mermaid(&graph_reads::build_forest(graph))),
    })
}

/// A string as a JavaScript template writes it, and whether it is there and not empty.
fn word<'a>(node: &'a Value, key: &str) -> Option<&'a str> {
    node[key].as_str().filter(|text| !text.is_empty())
}

fn children(node: &Value) -> &[Value] {
    node["children"].as_array().map_or(&[], Vec::as_slice)
}

fn describe(node: &Value) -> String {
    let text = |key| node[key].as_str().unwrap_or("null");
    let label = text("label");
    let kind = word(node, "kind")
        .filter(|kind| *kind != label)
        .map_or_else(String::new, |kind| format!("/{kind}"));
    let status = word(node, "status").map_or_else(String::new, |status| format!(" ({status})"));
    let edge = match word(node, "edgeStatus") {
        Some("synced") => " [synced]",
        Some(_) => " [OUT OF SYNC]",
        None => "",
    };
    let review = if node["reviewNeeded"] == true {
        " [REVIEW NEEDED]"
    } else {
        ""
    };
    let repeated = if node["repeated"] == true {
        " (see above)"
    } else {
        ""
    };
    format!(
        "{} <{label}{kind}> {}{status}{edge}{review}{repeated}",
        text("ref"),
        text("title")
    )
}

/// `renderText` of `graph/tree.ts`.
fn render_text(forest: &[Value]) -> String {
    fn below(node: &Value, prefix: &str, lines: &mut Vec<String>) {
        let all = children(node);
        for (at, child) in all.iter().enumerate() {
            let last = at + 1 == all.len();
            let branch = if last { "└─ " } else { "├─ " };
            lines.push(format!("{prefix}{branch}{}", describe(child)));
            let indent = if last { "   " } else { "│  " };
            below(child, &format!("{prefix}{indent}"), lines);
        }
    }
    let mut lines = Vec::new();
    for root in forest {
        lines.push(describe(root));
        below(root, "", &mut lines);
    }
    lines.join("\n")
}

#[derive(Default)]
struct Mermaid<'a> {
    ids: std::collections::HashMap<&'a str, String>,
    nodes: Vec<String>,
    edges: Vec<String>,
    out_of_sync: Vec<String>,
}

impl<'a> Mermaid<'a> {
    fn id_of(&mut self, node: &'a Value) -> String {
        let reference = node["ref"].as_str().unwrap_or("null");
        if let Some(id) = self.ids.get(reference) {
            return id.clone();
        }
        let id = format!("n{}", self.ids.len());
        self.ids.insert(reference, id.clone());
        let title = node["title"].as_str().unwrap_or("null");
        let status = word(node, "status").map_or_else(String::new, |status| format!(" ({status})"));
        let text = format!("{reference}: {title}{status}").replace('"', "#quot;");
        self.nodes.push(format!("  {id}[\"{text}\"]"));
        id
    }

    fn walk(&mut self, node: &'a Value) {
        let parent = self.id_of(node);
        for child in children(node) {
            let id = self.id_of(child);
            let via = child["via"].as_str().unwrap_or_default();
            self.edges.push(format!("  {parent} -->|{via}| {id}"));
            let drifted = child["edgeStatus"] == "out_of_sync" || child["status"] == "out_of_sync";
            if drifted && !self.out_of_sync.contains(&id) {
                self.out_of_sync.push(id);
            }
            self.walk(child);
        }
    }
}

/// `renderMermaid` of `graph/tree.ts`.
fn render_mermaid(forest: &[Value]) -> String {
    let mut chart = Mermaid::default();
    for root in forest {
        chart.walk(root);
    }
    let mut lines = vec!["flowchart TD".to_owned()];
    lines.append(&mut chart.nodes);
    lines.append(&mut chart.edges);
    if !chart.out_of_sync.is_empty() {
        lines.push("  classDef drift fill:#fdd,stroke:#c00".to_owned());
        lines.push(format!("  class {} drift", chart.out_of_sync.join(",")));
    }
    lines.join("\n")
}
