//! The inbox and the triage of feedback (`api/project-feedback.ts` and `core/feedback`). The routes
//! of the app refuse to write a feedback with a working copy; the tools queue the change for it.

use std::collections::HashSet;

use chrono::Utc;
use falkordb::FalkorValue;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use super::{
    conflict,
    documents::is_doc_id,
    invalid, not_found,
    work_orders::{is_actor, needs_node_for_work_orders},
    Call, Stop,
};
use crate::{
    auth::ProjectAccess,
    engine::{self, EngineTx, Project},
    error::ApiError,
    graph_reads::{self, locale_compare},
    permissions::Action,
    query::Query,
    rules::{
        frontmatter_document::ParsedDoc,
        frontmatter_ids::{next_id, slugify, today_iso},
        frontmatter_render::render_document,
        triage::{self, Candidate, Decision, Reason, Settings},
    },
    state::AppState,
    store::{code_state, documents, StoreError},
};

const CLOSE_REASONS: [&str; 4] = ["resuelto", "parcial", "falso", "no_es_un_problema"];
/// `GET_NODE` of `queries.ts`, only what triage reads.
const NODE: &str = "MATCH (n:Node {project_id: $projectId, id: $id}) \
     RETURN [l IN labels(n) WHERE l <> 'Node'][0], n {.title, .body, .tags}";

/// The published documents of the project.
async fn published(call: &Call) -> Result<(Project, Vec<ParsedDoc>), Stop> {
    let pool = call.state.pool();
    let project = Project::load(pool, &call.access.org_id, call.project).await?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let docs = engine::scan(&mut tx, &project).await?.docs;
    Ok((project, docs))
}

pub(super) async fn inbox(call: &Call) -> Result<Value, Stop> {
    call.require(Action::View)?;
    let query = Query::parse(call.parts.uri.query().unwrap_or_default());
    let status = query.string("status", 0, 40)?;
    let kind = query.choice("kind", &["FB", "ART"])?;
    let source = query.string("source", 0, 60)?;
    let needle = query.string("q", 0, 200)?.map(str::to_lowercase);
    let limit = query.int("limit", 1, 200)?.unwrap_or(25);
    let offset = query.int("offset", 0, i64::MAX)?.unwrap_or(0);
    // An empty filter filters nothing.
    let given = |filter: Option<&str>| filter.filter(|f| !f.is_empty()).map(str::to_owned);
    let (status, source) = (given(status), given(source));

    let (_, docs) = published(call).await?;
    let mut items: Vec<Value> = docs
        .iter()
        .filter(|d| matches!(d.kind(), "FB" | "ART"))
        .filter(|d| kind.is_none_or(|kind| d.kind() == kind))
        .filter(|d| status.as_ref().is_none_or(|s| d.node.status == *s))
        .filter(|d| {
            source
                .as_deref()
                .is_none_or(|s| d.text("source") == Some(s))
        })
        .filter(|d| {
            needle.as_ref().is_none_or(|needle| {
                [&d.node.id, &d.node.title, &d.node.body]
                    .iter()
                    .any(|text| text.to_lowercase().contains(needle))
            })
        })
        .map(item)
        .collect();
    // Newest first, the id breaking ties, so that pages never overlap.
    let text = |item: &Value, key: &str| item[key].as_str().unwrap_or_default().to_owned();
    items.sort_by(|a, b| {
        locale_compare(&text(b, "receivedAt"), &text(a, "receivedAt"))
            .then_with(|| locale_compare(&text(b, "id"), &text(a, "id")))
    });
    let total = items.len();
    let page: Vec<Value> = items
        .into_iter()
        .skip(usize::try_from(offset).unwrap_or(usize::MAX))
        .take(usize::try_from(limit).unwrap_or_default())
        .collect();
    Ok(json!({ "items": page, "total": total }))
}

fn item(doc: &ParsedDoc) -> Value {
    let feedback = doc.kind() == "FB";
    let links = if feedback {
        "informs"
    } else {
        "provides_context_for"
    };
    json!({
        "id": doc.node.id,
        "kind": doc.kind(),
        "title": doc.node.title,
        "body": doc.node.body,
        "status": doc.node.status,
        "source": doc.frontmatter.get("source"),
        "links": doc.list(links).collect::<Vec<_>>(),
        "receivedAt": doc.node.created_at.as_deref().unwrap_or("1970-01-01T00:00:00.000Z"),
        "duplicateOf": doc.text("duplicate_of").filter(|_| feedback),
    })
}

/// `projects.settings.triage`, with its defaults, and how many candidates to ask for.
async fn settings(state: &AppState, access: &ProjectAccess) -> Result<(Settings, i64), Stop> {
    #[derive(Deserialize)]
    #[serde(default)]
    struct Triage {
        auto_link_min_score: f64,
        auto_link_margin: f64,
        max_candidates: i64,
        min_matched_terms: usize,
    }
    impl Default for Triage {
        fn default() -> Self {
            Self {
                auto_link_min_score: 0.5,
                auto_link_margin: 1.05,
                max_candidates: 5,
                min_matched_terms: 2,
            }
        }
    }
    let mut tx = state.tenant(&access.org_id).await?;
    let stored: Option<Value> =
        sqlx::query_scalar("SELECT settings->'triage' FROM projects WHERE id = $1::uuid")
            .bind(&access.project_id)
            .fetch_one(&mut *tx)
            .await?;
    let stored = stored.map(serde_json::from_value::<Triage>).transpose();
    let stored = stored
        .map_err(|error| Stop::Failed(ApiError::internal(error)))?
        .unwrap_or_default();
    let settings = Settings {
        auto_link_margin: stored.auto_link_margin,
        auto_link_min_score: stored.auto_link_min_score,
        min_matched_terms: stored.min_matched_terms,
    };
    Ok((settings, stored.max_candidates))
}

/// The label of a node of the graph and the text the fulltext index covers.
async fn node(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Option<(String, String)>, Stop> {
    let params = vec![("id", FalkorValue::String(id.to_owned()))];
    let graph = &access.graph_project_id;
    let rows = state.graph_rows(graph, NODE, params).await?;
    Ok(rows.into_iter().next().map(|row| {
        let label = row.first().and_then(Value::as_str).unwrap_or_default();
        let node = row.get(1).cloned().unwrap_or_default();
        let tags: Vec<&str> = node["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        let tags = tags.join(" ");
        let parts = [node["title"].as_str(), node["body"].as_str(), Some(&*tags)];
        let text: Vec<&str> = parts
            .into_iter()
            .flatten()
            .filter(|p| !p.is_empty())
            .collect();
        (label.to_owned(), text.join(" "))
    }))
}

/// How a text links to the features: those it mentions, the search hits and what was decided.
async fn rank(
    state: &AppState,
    access: &ProjectAccess,
    body: &str,
) -> Result<(Vec<String>, Vec<Value>, Decision), Stop> {
    let (settings, max) = settings(state, access).await?;
    let mut mentions = Vec::new();
    for id in triage::feature_mentions(body) {
        if node(state, access, &id)
            .await?
            .is_some_and(|(label, _)| label == "Feature")
        {
            mentions.push(id);
        }
    }
    let limit = max.clamp(1, 100);
    let hits = graph_reads::search_hits(state, access, body, Some("Feature"), limit).await?;
    let mut found: Vec<Candidate> = hits
        .iter()
        .map(|hit| Candidate {
            id: hit["id"].as_str().unwrap_or_default().to_owned(),
            score: hit["score"].as_f64().unwrap_or_default(),
            text: String::new(),
        })
        .collect();
    // Only the top one can be linked by its score.
    if let Some(top) = found.first_mut() {
        top.text = node(state, access, &top.id)
            .await?
            .map_or_default(|(_, text)| text);
    }
    let decision = triage::decide(body, &mentions, &found, settings);
    Ok((mentions, hits, decision))
}

pub(super) async fn candidates(call: &Call) -> Result<Value, Stop> {
    call.require(Action::View)?;
    let (_, docs) = published(call).await?;
    let doc = docs
        .iter()
        .find(|d| d.id() == call.id && matches!(d.kind(), "FB" | "ART"))
        .ok_or_else(not_found)?;
    let (mentions, hits, decision) = rank(&call.state, &call.access, &doc.node.body).await?;
    let candidates: Vec<Value> = hits
        .iter()
        .map(|hit| {
            let linked = decision
                .auto_link_to
                .iter()
                .any(|id| hit["id"] == id.as_str());
            let reason = if linked {
                decision.reason
            } else {
                Reason::None
            };
            json!({ "featureId": hit["id"], "score": hit["score"], "reason": reason })
        })
        .collect();
    Ok(json!({
        "mentions": mentions,
        "candidates": candidates,
        "autoLinkTo": decision.auto_link_to,
        "reason": decision.reason,
        "proposal": decision.proposal,
    }))
}

/// `triageText`, for the MCP tool.
pub(crate) async fn triage_text(
    state: &AppState,
    access: &ProjectAccess,
    text: &str,
) -> Result<Value, ApiError> {
    let (mentions, candidates, decision) = rank(state, access, text)
        .await
        .map_err(|_| ApiError::internal("the text could not be ranked"))?;
    Ok(json!({
        "mentions": mentions,
        "candidates": candidates,
        "autoLinkTo": decision.auto_link_to,
        "reason": decision.reason,
        "proposal": decision.proposal,
    }))
}

fn actor(call: &Call) -> Result<String, Stop> {
    let by = call.actor();
    if is_actor(&by) {
        return Ok(by);
    }
    Err(conflict(format!(
        "invalid actor: {by} (expected agent:name or dev:name)"
    )))
}

/// A string of `min` to `max` UTF-16 units, or nothing.
fn optional<'a>(
    body: &'a Map<String, Value>,
    name: &str,
    min: usize,
    max: usize,
) -> Result<Option<&'a str>, Stop> {
    let fits = |text: &&str| (min..=max).contains(&text.encode_utf16().count());
    body.get(name)
        .map(|value| value.as_str().filter(fits).ok_or_else(invalid_body))
        .transpose()
}

/// `submit_feedback`: a new FB, triaged as it is born.
pub(super) async fn submit(call: &Call) -> Result<Value, Stop> {
    submit_via(call, None).await
}

/// [`submit`], saying in the app's audit row where it was asked for.
pub(super) async fn submit_via(call: &Call, via: Option<&str>) -> Result<Value, Stop> {
    call.require(Action::SubmitFeedback)?;
    let body = call.body()?;
    let text = optional(&body, "text", 1, 20_000)?.ok_or_else(invalid_body)?;
    let source = optional(&body, "source", 1, 60)?.ok_or_else(invalid_body)?;
    let customer = optional(&body, "customer", 0, 120)?;
    let title = optional(&body, "title", 1, 300)?;

    // Ranked before the lock: it takes connections of its own, and many calls holding one while they
    // wait for the project would leave the pool without them.
    let (_, hits, decision) = rank(&call.state, &call.access, text).await?;
    let mut tx = call.begin().await?;
    let project = tx.project().clone();
    if needs_node_for_work_orders(tx.conn(), project.id, call.state.live_docs()).await? {
        return Err(Stop::Node);
    }
    let folder: Option<String> =
        sqlx::query_scalar("SELECT settings->'folders'->>'FB' FROM projects WHERE id = $1")
            .bind(project.id)
            .fetch_one(tx.conn())
            .await?;
    let folder = folder.as_deref().unwrap_or("docs/feedback");
    let scan = engine::scan(tx.conn(), &project).await?;

    let id = next_id("FB", scan.ids.iter().map(String::as_str));
    let title = title.map_or_else(
        || match triage::feedback_title(text) {
            "" => id.clone(),
            derived => derived.to_owned(),
        },
        str::to_owned,
    );
    let mut front = fields([
        ("id", id.as_str().into()),
        ("type", "FB".into()),
        ("title", title.as_str().into()),
        ("status", "new".into()),
        ("created_at", today_iso(Utc::now()).into()),
        ("source", source.into()),
    ]);
    if let Some(customer) = customer {
        front.insert("customer".to_owned(), customer.into());
    }
    front.insert("informs".to_owned(), decision.auto_link_to.clone().into());
    let content = render_document(&front, &format!("## Feedback\n\n{text}"))
        .map_err(|error| conflict(error.clone()))?;
    let path = format!("{folder}/{id}-{}.md", slugify(&title));
    tx.create_document(&path, &content).await?;
    engine::refresh(&mut tx).await?;
    // The tool and the route of the app name the write differently.
    let (action, metadata) = if call.mcp.is_some() {
        ("mcp.submit_feedback", json!({}))
    } else {
        let mut metadata = json!({ "reason": decision.reason, "linkedTo": decision.auto_link_to });
        if let Some(via) = via {
            metadata["via"] = via.into();
        }
        ("feedback.submitted", metadata)
    };
    call.audit(tx.conn(), action, &id, metadata).await?;
    call.commit(tx).await?;
    Ok(json!({
        "id": id,
        "path": path,
        "linkedTo": decision.auto_link_to,
        "reason": decision.reason,
        "candidates": hits,
        "proposal": decision.proposal,
    }))
}

fn invalid_body() -> Stop {
    invalid("invalid body")
}

/// The 409 of the app for a feedback with a working copy.
pub(super) fn pending_republish(id: &str, what: &str) -> Stop {
    Stop::Code(
        "pending_republish",
        format!("{id} has a live working copy; the {what} will apply once it is republished"),
    )
}

/// The write of some feedback, begun, with the published documents.
async fn open(call: &Call) -> Result<(EngineTx, Vec<ParsedDoc>), Stop> {
    let mut tx = call.begin().await?;
    let project = tx.project().clone();
    if needs_node_for_work_orders(tx.conn(), project.id, call.state.live_docs()).await? {
        return Err(Stop::Node);
    }
    let docs = engine::scan(tx.conn(), &project).await?.docs;
    Ok((tx, docs))
}

/// `isTriageable`: the routes of the app refuse what is not there or has a working copy.
async fn triageable(call: &Call, what: &str) -> Result<(), Stop> {
    if call.mcp.is_some() {
        return Ok(());
    }
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    match documents::find(&mut tx, call.project, &call.id).await? {
        None => Err(not_found()),
        Some(row) if row.origin == "collab" => Err(pending_republish(&call.id, what)),
        Some(_) => Ok(()),
    }
}

/// Writes the fields, refreshes, audits and commits. Answers `applied`: `deferred` when the status
/// waits for the live editor.
async fn write(
    call: &Call,
    mut tx: EngineTx,
    fields: Map<String, Value>,
    action: &str,
    metadata: Value,
) -> Result<&'static str, Stop> {
    let written = tx.update_document(&call.id, &fields).await?;
    let now = |wanted: &Value| written.text("status") == wanted.as_str();
    let applied = if fields.get("status").is_none_or(now) {
        "immediate"
    } else {
        "deferred"
    };
    engine::refresh(&mut tx).await?;
    call.audit(tx.conn(), action, &call.id, metadata).await?;
    call.commit(tx).await?;
    Ok(applied)
}

fn fields<const N: usize>(entries: [(&str, Value); N]) -> Map<String, Value> {
    entries
        .into_iter()
        .map(|(key, value)| (key.to_owned(), value))
        .collect()
}

/// A list of document ids.
fn doc_ids(value: &Value) -> Result<Vec<String>, Stop> {
    let ids = value.as_array().ok_or_else(invalid_body)?;
    ids.iter()
        .map(|id| id.as_str().filter(|id| is_doc_id(id)).map(str::to_owned))
        .collect::<Option<_>>()
        .ok_or_else(invalid_body)
}

fn doc_id(value: Option<&Value>) -> Result<&str, Stop> {
    value
        .and_then(Value::as_str)
        .filter(|id| is_doc_id(id))
        .ok_or_else(invalid_body)
}

pub(super) async fn triage(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let informs = body
        .get("informs")
        .map(doc_ids)
        .transpose()?
        .unwrap_or_default();
    let root = match body.get("root") {
        None => None,
        Some(root) => Some(root.as_bool().ok_or_else(invalid_body)?),
    };
    let mut seen = HashSet::new();
    let informs: Vec<String> = informs
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect();

    triageable(call, "link").await?;
    let (tx, docs) = open(call).await?;
    let linked = triage::triage(&docs, &call.id, &informs, root).map_err(conflict)?;
    let mut update = fields([
        ("informs", linked.clone().into()),
        ("status", "triaged".into()),
    ]);
    if let Some(root) = root {
        update.insert("root".to_owned(), root.into());
    }
    let root = root.unwrap_or(false);
    let metadata = json!({ "linkedTo": linked, "root": root });
    let applied = write(call, tx, update, "feedback.triaged", metadata).await?;
    Ok(json!({ "result": {
        "id": call.id, "linkedTo": linked, "root": root, "applied": applied,
    } }))
}

pub(super) async fn close(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let reason = body
        .get("reason")
        .and_then(Value::as_str)
        .filter(|reason| CLOSE_REASONS.contains(reason))
        .ok_or_else(invalid_body)?;
    let resolved_by: Vec<&str> = match body.get("resolvedBy") {
        None => Vec::new(),
        Some(list) => list
            .as_array()
            .filter(|list| list.len() <= 20)
            .and_then(|list| {
                let fits = |r: &&str| (1..=300).contains(&r.encode_utf16().count());
                list.iter().map(|r| r.as_str().filter(fits)).collect()
            })
            .ok_or_else(invalid_body)?,
    };
    triageable(call, "change").await?;
    let by = actor(call)?;

    let (tx, docs) = open(call).await?;
    triage::close(&docs, &call.id).map_err(conflict)?;
    let closed_at = code_state::iso(Utc::now());
    let mut update = fields([
        ("status", "closed".into()),
        ("closed_at", closed_at.as_str().into()),
        ("closed_by", by.into()),
        ("close_reason", reason.into()),
    ]);
    if !resolved_by.is_empty() {
        update.insert("resolved_by".to_owned(), resolved_by.clone().into());
    }
    let metadata = json!({ "reason": reason, "resolvedBy": resolved_by });
    let applied = write(call, tx, update, "feedback.closed", metadata).await?;
    Ok(json!({ "result": {
        "id": call.id, "status": "closed", "reason": reason, "resolvedBy": resolved_by,
        "closedAt": closed_at, "applied": applied,
    } }))
}

/// `dismiss_feedback`: the app only dismisses in batches.
pub(super) async fn dismiss(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let reason = body
        .get("reason")
        .and_then(Value::as_str)
        .filter(|reason| CLOSE_REASONS.contains(reason))
        .ok_or_else(invalid_body)?;
    let (tx, docs) = open(call).await?;
    triage::dismiss(&docs, &call.id).map_err(conflict)?;
    let update = fields([
        ("status", "dismissed".into()),
        ("dismiss_reason", reason.into()),
    ]);
    let metadata = json!({ "reason": reason });
    let applied = write(call, tx, update, "mcp.dismiss_feedback", metadata).await?;
    Ok(json!({
        "id": call.id, "status": "dismissed", "reason": reason, "applied": applied,
    }))
}

/// `link_feedback`: links in any status and never changes it.
pub(super) async fn link(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let informs = body
        .get("informs")
        .map(doc_ids)
        .transpose()?
        .unwrap_or_default();
    let root = match body.get("root") {
        None => None,
        Some(root) => Some(root.as_bool().ok_or_else(invalid_body)?),
    };
    let by = actor(call)?;
    let mut seen = HashSet::new();
    let requested: Vec<String> = informs
        .iter()
        .filter(|id| seen.insert(id.as_str()))
        .cloned()
        .collect();

    let (tx, docs) = open(call).await?;
    let linked = triage::link(&docs, &call.id, &requested, root).map_err(conflict)?;
    let old = docs
        .iter()
        .find(|d| d.id() == call.id)
        .ok_or_else(not_found)?;
    let status = old.text("status").unwrap_or("new").to_owned();
    let is_root = root.unwrap_or_else(|| old.flag("root"));
    let mut update = fields([("informs", linked.clone().into())]);
    if let Some(root) = root {
        update.insert("root".to_owned(), root.into());
    }
    let metadata = json!({ "informs": informs, "root": root });
    let applied = write(call, tx, update, "mcp.link_feedback", metadata).await?;
    Ok(json!({
        "id": call.id, "status": status, "linkedTo": linked, "root": is_root,
        "linkedBy": by, "applied": applied,
    }))
}

pub(super) async fn duplicate(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let of = doc_id(body.get("duplicateOf"))?;
    triageable(call, "change").await?;
    let (tx, docs) = open(call).await?;
    triage::duplicate(&docs, &call.id, of).map_err(conflict)?;
    let update = fields([("status", "duplicate".into()), ("duplicate_of", of.into())]);
    let metadata = json!({ "duplicateOf": of });
    let applied = write(call, tx, update, "feedback.marked_duplicate", metadata).await?;
    Ok(json!({ "result": {
        "id": call.id, "status": "duplicate", "duplicateOf": of, "applied": applied,
    } }))
}

struct Batch<'a> {
    action: &'a str,
    ids: Vec<String>,
    reason: Option<&'a str>,
    duplicate_of: Option<&'a str>,
}

/// `triageBatchInputSchema`.
fn batch(body: &Map<String, Value>) -> Result<Batch<'_>, Stop> {
    let action = body
        .get("action")
        .and_then(Value::as_str)
        .filter(|a| matches!(*a, "dismiss" | "duplicate"))
        .ok_or_else(invalid_body)?;
    let ids = doc_ids(body.get("ids").ok_or_else(invalid_body)?)?;
    let reason = match body.get("reason") {
        None => None,
        Some(reason) => Some(
            reason
                .as_str()
                .filter(|r| r.encode_utf16().count() <= 2000)
                .ok_or_else(invalid_body)?,
        ),
    };
    let duplicate_of = match body.get("duplicateOf") {
        None => None,
        of => Some(doc_id(of)?),
    };
    if !(1..=200).contains(&ids.len()) || (action == "duplicate" && duplicate_of.is_none()) {
        return Err(invalid_body());
    }
    Ok(Batch {
        action,
        ids,
        reason,
        duplicate_of,
    })
}

/// One item of a batch: the fields to write, or why it cannot be.
fn item_fields(
    batch: &Batch<'_>,
    docs: &[ParsedDoc],
    id: &str,
) -> Result<Map<String, Value>, String> {
    if batch.action == "dismiss" {
        triage::dismiss(docs, id)?;
        let mut update = fields([("status", "dismissed".into())]);
        if let Some(reason) = batch.reason {
            update.insert("dismiss_reason".to_owned(), reason.into());
        }
        return Ok(update);
    }
    let of = batch.duplicate_of.unwrap_or_default();
    triage::duplicate(docs, id, of)?;
    Ok(fields([
        ("status", "duplicate".into()),
        ("duplicate_of", of.into()),
    ]))
}

pub(super) async fn triage_batch(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let batch = batch(&body)?;
    let mut seen = HashSet::new();
    let unique: Vec<String> = batch
        .ids
        .iter()
        .filter(|id| seen.insert(id.as_str()))
        .cloned()
        .collect();

    let (mut tx, docs) = open(call).await?;
    let mut live = HashSet::new();
    for id in &unique {
        let row = documents::find(tx.conn(), call.project, id).await?;
        if row.is_some_and(|row| row.origin == "collab") {
            live.insert(id.as_str());
        }
    }
    // The core judges the target only when some item reaches it.
    if let Some(of) = batch.duplicate_of.filter(|_| batch.action == "duplicate") {
        if live.len() < unique.len() {
            triage::duplicate_target(&docs, of).map_err(conflict)?;
        }
    }
    let mut results = Vec::new();
    let mut ok = 0;
    for id in &unique {
        // Every item is judged on the documents as they were before the batch.
        let fields = if live.contains(id.as_str()) {
            Err("pending_republish".to_owned())
        } else {
            item_fields(&batch, &docs, id)
        };
        let outcome = match fields {
            Ok(update) => match tx.update_document(id, &update).await {
                Ok(_) => Ok(()),
                Err(StoreError::Refused(message)) => Err(message),
                Err(error) => return Err(error.into()),
            },
            Err(message) => Err(message),
        };
        results.push(match outcome {
            Ok(()) => {
                ok += 1;
                json!({ "id": id, "ok": true })
            }
            Err(error) => json!({ "id": id, "ok": false, "error": error }),
        });
    }
    if ok > 0 {
        engine::refresh(&mut tx).await?;
    }
    let failed = results.len() - ok;
    let metadata = json!({ "action": batch.action, "ok": ok, "failed": failed, "ids": batch.ids });
    let target = batch.ids.join(",");
    call.audit(tx.conn(), "feedback.triage_batched", &target, metadata)
        .await?;
    call.commit(tx).await?;
    Ok(json!({ "result": {
        "action": batch.action, "results": results, "ok": ok, "failed": failed,
    } }))
}
