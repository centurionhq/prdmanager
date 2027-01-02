//! The tools of the panel's chat (`agent/tools/`): the project's reads, the open document and
//! `propose_edit`. Who asks is read again on every call.

use std::{
    collections::{BTreeMap, HashMap},
    sync::LazyLock,
};

use prdm_agent::{ToolDefinition, ToolError, ToolSpec, Tools, DEFAULT_MAX_OUTPUT_BYTES};
use serde_json::{json, Map, Value};
use sqlx::types::Json;

use super::{document, schema, store, store::Transcript, unpublished};
use crate::{
    auth::ProjectAccess,
    derived, graph_reads,
    permissions::{can, Action},
    rules::{
        validate::{validate_document, Mode, ValidateDocumentInput, ValidationContext},
        validate_forbidden::injection_issues,
    },
    state::AppState,
    store::documents,
};

/// What `shared/agent-tools.json` holds: the tools and the templates `get_template` hands out.
#[derive(serde::Deserialize)]
struct Shared {
    tools: Vec<ToolDefinition>,
    templates: HashMap<String, String>,
}

static SHARED: LazyLock<Shared> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../shared/agent-tools.json"))
        .expect("agent-tools.json is generated")
});

/// Braces, quotes, the field names and the `children` array of one node of the product tree.
const NODE_JSON_OVERHEAD: usize = 70;
const MAX_TREE_BYTES: usize = 16 * 1024;
const MAX_TREE_DEPTH: usize = 8;
const RECENT_BLUEPRINTS: usize = 8;
/// Frontmatter fields that hold a list.
const LIST_FIELDS: [&str; 8] = [
    "tags",
    "implements",
    "evolves_from",
    "justified_by",
    "informs",
    "architects",
    "provides_context_for",
    "impacts_paths",
];
const FIELD_NAMES: [&str; 6] = [
    "id",
    "type",
    "title",
    "status",
    "created_at",
    "review_needed",
];

/// Anything unexpected: the model learns nothing of it.
#[track_caller]
fn failed<E>(_: E) -> ToolError {
    // The error can carry what was being written: only its place is logged.
    let place = std::panic::Location::caller();
    tracing::error!(%place, "an agent tool failed");
    ToolError::new("tool_error", "the tool failed unexpectedly")
}

fn refused(code: &str, message: impl Into<String>) -> ToolError {
    ToolError::new(code, message)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

/// A node without the server's bookkeeping, and without its body unless asked.
fn structural(node: &Value, body: bool) -> Value {
    let Value::Object(node) = node else {
        return node.clone();
    };
    let hidden = ["project_id", "content_hash", "tags_text", "mirrorPath"];
    node.iter()
        .filter(|(key, _)| !hidden.contains(&key.as_str()) && (body || *key != "body"))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect::<Map<_, _>>()
        .into()
}

fn counted<'a>(keys: impl Iterator<Item = &'a str>) -> Value {
    let mut counts = Map::new();
    for key in keys {
        let count = counts.get(key).and_then(Value::as_u64).unwrap_or(0);
        counts.insert(key.to_owned(), (count + 1).into());
    }
    counts.into()
}

fn status(slug: &str, nodes: &[Value]) -> Value {
    let work_orders: Vec<&Value> = nodes.iter().filter(|n| n["label"] == "WorkOrder").collect();
    let number = |node: &Value| {
        text(node, "ref")
            .rsplit_once('-')
            .and_then(|(_, digits)| digits.parse::<i64>().ok())
            .unwrap_or(-1)
    };
    let mut blueprints: Vec<&Value> = nodes.iter().filter(|n| n["label"] == "Blueprint").collect();
    blueprints.sort_by_key(|node| std::cmp::Reverse(number(node)));
    let recent: Vec<Value> = blueprints
        .iter()
        .take(RECENT_BLUEPRINTS)
        .map(|n| json!({ "id": n["ref"], "kind": n["kind"], "title": n["title"], "status": n["status"] }))
        .collect();
    json!({
        "project": slug,
        "documentsByKind": counted(nodes.iter().filter_map(|n| n["kind"].as_str())),
        "workOrders": {
            "total": work_orders.len(),
            "byStatus": counted(work_orders.iter().filter_map(|n| n["status"].as_str())),
        },
        "recentBlueprints": recent,
    })
}

/// The walk of the product tree, within a budget of bytes so the answer stays whole JSON.
struct Tree<'a> {
    features: BTreeMap<&'a str, &'a Value>,
    children: HashMap<&'a str, Vec<&'a str>>,
    budget: usize,
    spent: bool,
}

impl<'a> Tree<'a> {
    fn each(&mut self, mut ids: Vec<&'a str>, seen: &mut Vec<&'a str>) -> Vec<Value> {
        ids.sort_by(|a, b| graph_reads::locale_compare(a, b));
        let mut built = Vec::new();
        for id in ids {
            if self.spent {
                break;
            }
            seen.push(id);
            built.push(self.node(id, seen));
            seen.pop();
        }
        built
    }

    fn node(&mut self, id: &'a str, seen: &mut Vec<&'a str>) -> Value {
        let node = self.features[id];
        let cost = NODE_JSON_OVERHEAD
            + ["ref", "kind", "title", "status"]
                .iter()
                .map(|key| text(node, key).len())
                .sum::<usize>();
        self.spent = cost >= self.budget;
        self.budget = self.budget.saturating_sub(cost);
        // `seen` holds the path down to this node, which is one deeper than its depth.
        let children = if seen.len() > MAX_TREE_DEPTH {
            Vec::new()
        } else {
            let all = self.children.get(id).cloned().unwrap_or_default();
            all.into_iter().filter(|c| !seen.contains(c)).collect()
        };
        let children = self.each(children, seen);
        json!({ "id": node["ref"], "kind": node["kind"], "title": node["title"], "status": node["status"], "children": children })
    }
}

/// A `PRD`/`FR` hangs off the `BC` that justifies it, everything else off what it evolves from.
fn product_tree(slug: &str, nodes: &[Value], edges: &[Value]) -> Value {
    let features: BTreeMap<&str, &Value> = nodes
        .iter()
        .filter(|n| n["label"] == "Feature")
        .map(|n| (text(n, "ref"), n))
        .collect();
    let linked = |kind: &'static str| {
        let features = &features;
        edges
            .iter()
            .filter(move |e| e["type"] == kind)
            .map(|e| (text(e, "from"), text(e, "to")))
            .filter(|(from, to)| features.contains_key(from) && features.contains_key(to))
    };
    let mut parent: BTreeMap<&str, &str> = BTreeMap::new();
    for (from, to) in linked("EVOLVES_FROM") {
        parent.entry(from).or_insert(to);
    }
    for (from, to) in linked("JUSTIFIED_BY") {
        if features[to]["kind"] == "BC" {
            parent.insert(from, to);
        }
    }
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for (child, father) in &parent {
        children.entry(father).or_default().push(child);
    }
    let roots: Vec<&str> = features
        .keys()
        .filter(|id| !parent.contains_key(*id))
        .copied()
        .collect();
    let total = features.len();
    let mut tree = Tree {
        features,
        children,
        budget: MAX_TREE_BYTES,
        spent: false,
    };
    let built = tree.each(roots, &mut Vec::new());
    json!({ "project": slug, "features": built, "totalFeatures": total, "truncated": tree.spent })
}

/// Where `needle` starts the `occurrence`-th time, overlaps included.
fn find(haystack: &str, needle: &str, occurrence: u64) -> Option<usize> {
    let mut from = 0;
    let mut at = 0;
    for _ in 0..=occurrence {
        at = from + haystack.get(from..)?.find(needle)?;
        from = at + haystack[at..].chars().next().map_or(1, char::len_utf8);
    }
    Some(at)
}

/// Is this a frontmatter line rather than body text?
fn frontmatter_line(expected: &str, fields: &Map<String, Value>) -> bool {
    let Some((key, _)) = expected.trim_start().split_once(':') else {
        return false;
    };
    let key = key.trim_end();
    FIELD_NAMES.contains(&key) || LIST_FIELDS.contains(&key) || fields.contains_key(key)
}

/// What `fields` of a proposal may not do.
fn check_fields(fields: &Value, current: &Map<String, Value>) -> Result<(), ToolError> {
    let set = fields["set"].as_object().cloned().unwrap_or_default();
    let unset: Vec<&str> = fields["unset"]
        .as_array()
        .map_or_default(|all| all.iter().filter_map(Value::as_str).collect());
    if let Some((key, value)) = set
        .iter()
        .find(|(key, value)| LIST_FIELDS.contains(&key.as_str()) && value.is_string())
    {
        let value = value.as_str().unwrap_or_default();
        return Err(refused("field_type_mismatch", format!(
            "\"{key}\" is a list field: it must be a JSON array of strings (e.g. [\"SDD-001\", \"SDD-002\"]), not a single comma-separated string. Split \"{value}\" into its own array yourself and send that."
        )));
    }
    let snake = |key: &str| {
        key.starts_with(|c: char| c.is_ascii_lowercase())
            && key
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
    };
    if let Some(key) = set
        .keys()
        .map(String::as_str)
        .chain(unset.iter().copied())
        .find(|key| !snake(key))
    {
        let key = Value::from(key);
        return Err(refused(
            "invalid_field_key",
            format!(
                "invalid field key {key}: field names must be snake_case (/^[a-z][a-z0-9_]*$/)"
            ),
        ));
    }
    let mut rendered = current.clone();
    rendered.extend(set);
    for key in unset {
        rendered.shift_remove(key);
    }
    let issues = injection_issues(&rendered, Some(current));
    if issues.is_empty() {
        return Ok(());
    }
    let said: Vec<String> = issues.into_iter().map(|issue| issue.message).collect();
    Err(refused("forbidden_fields", said.join("; ")))
}

pub(super) struct DocTools<'a> {
    state: AppState,
    access: ProjectAccess,
    slug: String,
    doc_id: Option<String>,
    transcript: Option<&'a Transcript>,
    specs: Vec<ToolSpec>,
}

impl<'a> DocTools<'a> {
    pub(super) fn new(
        state: AppState,
        access: ProjectAccess,
        params: &BTreeMap<String, String>,
        document: &documents::Document,
        transcript: &'a Transcript,
    ) -> Self {
        let param = |name: &str| params.get(name).cloned().unwrap_or_default();
        let specs = SHARED
            .tools
            .iter()
            .map(|definition| ToolSpec {
                writes: definition.name == "propose_edit",
                terminal: false,
                max_output_bytes: DEFAULT_MAX_OUTPUT_BYTES,
                definition: definition.clone(),
            })
            .collect();
        Self {
            state,
            access,
            slug: param("project_slug"),
            doc_id: Some(document.doc_id.clone()),
            transcript: Some(transcript),
            specs,
        }
    }

    /// The reads alone, for a turn of Construir: its conversation may have no document yet.
    pub(super) fn reader(
        state: AppState,
        access: ProjectAccess,
        slug: String,
        doc_id: Option<String>,
    ) -> Self {
        Self {
            state,
            access,
            slug,
            doc_id,
            transcript: None,
            specs: Vec::new(),
        }
    }

    /// What one of the read tools answers; its arguments and permission are the caller's to check.
    pub(super) async fn read(&self, name: &str, input: &Value) -> Result<Value, ToolError> {
        self.answer(name, input).await
    }
}

impl DocTools<'_> {
    async fn document(&self) -> Result<documents::Document, ToolError> {
        let project = self.access.project_id.parse().map_err(failed)?;
        let mut tx = self
            .state
            .tenant(&self.access.org_id)
            .await
            .map_err(failed)?;
        let doc_id = self
            .doc_id
            .as_deref()
            .ok_or_else(|| refused("no_document", "this conversation has no document yet"))?;
        documents::find(&mut tx, project, doc_id)
            .await
            .map_err(failed)?
            .ok_or_else(|| failed("the document is gone"))
    }

    async fn working(
        &self,
        document: &documents::Document,
    ) -> Result<document::Working, ToolError> {
        document::load(self.state.pool(), &self.access.org_id, document.id)
            .await
            .map_err(failed)
    }

    /// The permission of the call, on who the person is now.
    async fn allow(&self, action: Action) -> Result<(), ToolError> {
        let role = store::role(
            self.state.pool(),
            &self.access.org_id,
            &self.access.project_id,
            &self.access.user_id,
        )
        .await
        .map_err(failed)?
        .ok_or_else(|| failed("no longer a member"))?;
        if can(role, action) {
            Ok(())
        } else {
            Err(refused(
                "forbidden",
                "you do not have permission to use this tool on this project",
            ))
        }
    }

    async fn validate(&self, mode: &str) -> Result<Value, ToolError> {
        let document = self.document().await?;
        if document.kind == "WO" {
            return Err(refused(
                "not_editable",
                "work orders are generated and cannot be validated as a working copy",
            ));
        }
        let working = self.working(&document).await?;
        let mut fields = working.fields.clone();
        for key in ["id", "type", "title"] {
            fields.shift_remove(key);
        }
        let project = derived::project(&self.state, &self.access.org_id, &self.access.project_id)
            .await
            .map_err(failed)?;
        let _permit = derived::permit().await.map_err(failed)?;
        let scan = derived::scan(&self.state, &project).await.map_err(failed)?;
        let outcome = validate_document(
            &ValidateDocumentInput {
                kind: document.kind.clone(),
                title: working.title().to_owned(),
                fields: Some(fields),
                body: working.body.clone(),
                id: document.doc_id.clone(),
                mode: if mode == "publish" {
                    Mode::Publish
                } else {
                    Mode::Edit
                },
                base_hash: None,
                current_raw_hash: None,
            },
            &ValidationContext {
                docs: &scan.docs,
                ids: &scan.ids,
                grandfathered: &project.grandfathered,
            },
        )
        .map_err(failed)?;
        Ok(json!({ "issues": outcome.issues }))
    }

    async fn propose(&self, input: &Value) -> Result<Value, ToolError> {
        let document = self.document().await?;
        let working = self.working(&document).await?;
        let fields = &input["fields"];
        if !fields.is_null() {
            check_fields(fields, &working.fields)?;
        }
        let mut claimed: Vec<(usize, usize)> = Vec::new();
        let mut edits = Vec::new();
        for edit in input["edits"].as_array().into_iter().flatten() {
            let expected = text(edit, "expectedText");
            let occurrence = edit["occurrence"].as_u64().unwrap_or(0);
            let quoted = Value::from(expected);
            if expected.trim().is_empty() {
                return Err(refused("blank_expected_text", format!(
                    "expectedText {quoted} is empty or only whitespace, so a reviewer could never tell what it quotes. Anchor on real, visible text instead — a heading, a sentence — not a blank line."
                )));
            }
            let Some(from) = find(&working.body, expected, occurrence) else {
                let message = if frontmatter_line(expected, &working.fields) {
                    format!("expectedText {quoted} looks like a frontmatter field, and edits only match the document body. Change fields through the \"fields\" argument instead (e.g. fields.set).")
                } else {
                    format!("expectedText {quoted} (occurrence {occurrence}) was not found in the current document body")
                };
                return Err(refused("text_not_found", message));
            };
            let to = from + expected.len();
            if claimed.iter().any(|(a, b)| from < *b && *a < to) {
                return Err(refused(
                    "overlapping_edits",
                    "two or more edits in this proposal target overlapping text",
                ));
            }
            claimed.push((from, to));
            edits.push(json!({
                "expectedText": expected,
                "occurrence": occurrence,
                "replacement": edit["replacement"],
                "anchorStart": working.anchor(from),
                "anchorEnd": working.anchor(to),
            }));
        }
        drop(working);
        self.record(&document, input, edits).await.map_err(failed)
    }

    async fn record(
        &self,
        document: &documents::Document,
        input: &Value,
        edits: Vec<Value>,
    ) -> Result<Value, sqlx::Error> {
        let given = |value: &Value| (!value.is_null()).then(|| Json(value.clone()));
        let count = edits.len();
        let mut tx = crate::store::tenant(self.state.pool(), &self.access.org_id).await?;
        // The conversation was opened for this document, in its project.
        let id: uuid::Uuid = sqlx::query_scalar(
            "INSERT INTO agent_proposals (org_id, conversation_id, document_id, summary, edits, fields_set, \
             fields_unset, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
        )
        .bind(&self.access.org_id)
        .bind(self.transcript.and_then(Transcript::conversation))
        .bind(document.id)
        .bind(text(input, "summary"))
        .bind(Json(edits))
        .bind(given(&input["fields"]["set"]))
        .bind(given(&input["fields"]["unset"]))
        .bind(&self.access.user_id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(
            json!({ "proposalId": id, "status": "pending", "summary": input["summary"], "editCount": count }),
        )
    }

    /// A node the graph does not hold may be a document that is not published.
    async fn unpublished_node(&self, input: &Value) -> Result<Value, ToolError> {
        let found = unpublished::find(&self.state, &self.access, text(input, "id"))
            .await
            .map_err(failed)?;
        let Some(document) = found else {
            return Ok(json!({ "found": false }));
        };
        if input["includeBody"] != true {
            return Ok(unpublished::node(&document));
        }
        let (sections, page) = sections_of(input);
        unpublished::with_body(
            &self.state,
            &self.access,
            &document,
            sections.as_deref(),
            page,
        )
        .await
        .ok_or_else(|| failed("unreadable"))?
    }

    async fn answer(&self, name: &str, input: &Value) -> Result<Value, ToolError> {
        let (state, access) = (&self.state, &self.access);
        match name {
            "get_project_status" => {
                let graph = graph_reads::full_graph(state, access)
                    .await
                    .map_err(failed)?;
                Ok(status(&self.slug, &graph.nodes))
            }
            "get_product_tree" => {
                let graph = graph_reads::full_graph(state, access)
                    .await
                    .map_err(failed)?;
                Ok(product_tree(&self.slug, &graph.nodes, &graph.edges))
            }
            "get_node" => {
                let found = graph_reads::node_detail(state, access, text(input, "id"))
                    .await
                    .map_err(failed)?;
                let Some(found) = found else {
                    return self.unpublished_node(input).await;
                };
                let body = input["includeBody"] == true;
                Ok(
                    json!({ "found": true, "links": found["links"], "node": structural(&found["node"], body) }),
                )
            }
            "list_documents" => unpublished::list(state, access).await.map_err(failed),
            "search_project" => {
                let limit = input["limit"].as_i64().unwrap_or(10);
                let hits =
                    graph_reads::search_hits(state, access, text(input, "query"), None, limit)
                        .await
                        .map_err(failed)?;
                if hits.is_empty() {
                    // Nothing found is not «does not exist»: the model says what it looked for and where.
                    return Ok(json!({
                        "hits": hits,
                        "query": text(input, "query"),
                        "note": "only published documents are searched",
                    }));
                }
                Ok(json!({ "hits": hits }))
            }
            "get_feature_branch" => {
                let graph = graph_reads::subgraph_of(state, access, text(input, "featureId"))
                    .await
                    .map_err(failed)?;
                if graph.nodes.is_empty() {
                    return Ok(json!({ "found": false }));
                }
                let nodes: Vec<Value> = graph.nodes.iter().map(|n| structural(n, false)).collect();
                Ok(json!({ "found": true, "nodes": nodes, "edges": graph.edges }))
            }
            "get_template" => {
                let kind = text(input, "kind");
                let template = SHARED
                    .templates
                    .get(kind)
                    .ok_or_else(|| failed("no template"))?;
                Ok(json!({ "kind": kind, "template": template }))
            }
            "read_document" => {
                let document = self.document().await?;
                let working = self.working(&document).await?;
                let (sections, page) = sections_of(input);
                document::view(&working.fields, &working.body, sections.as_deref(), page)
            }
            "validate_document" => self.validate(text(input, "mode")).await,
            "propose_edit" => self.propose(input).await,
            _ => Err(failed("a tool with no implementation")),
        }
    }
}

/// The `sections` and `page` a read of a body asks for.
fn sections_of(input: &Value) -> (Option<Vec<u64>>, Option<u64>) {
    let sections = input["sections"]
        .as_array()
        .map(|all| all.iter().filter_map(whole).collect());
    (sections, whole(&input["page"]))
}

/// An integer argument, written `2` or `2.0`.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)] // the schema took it: whole, positive
fn whole(value: &Value) -> Option<u64> {
    value.as_f64().map(|value| value as u64)
}

impl Tools for DocTools<'_> {
    fn specs(&self) -> &[ToolSpec] {
        &self.specs
    }

    async fn run(&self, name: &str, arguments: Value) -> Result<Value, ToolError> {
        let spec = self.specs.iter().find(|s| s.definition.name == name);
        let spec = spec.ok_or_else(|| failed("unknown tool"))?;
        schema::validate(&spec.definition.parameters, &arguments)
            .map_err(|message| refused("invalid_arguments", message))?;
        self.allow(if spec.writes {
            Action::UseAgent
        } else {
            Action::View
        })
        .await?;
        if spec.writes {
            let document = self.document().await?;
            if document.origin == "generated" || document.workflow_state == "archived" {
                return Err(refused(
                    "document_read_only",
                    "this document is archived or generated and cannot be written",
                ));
            }
        }
        self.answer(name, &arguments).await
    }
}
