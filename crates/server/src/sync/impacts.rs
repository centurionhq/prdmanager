//! `impacts_paths` against what the commits of a blueprint's work orders touched
//! (`impacts-paths-drift.ts`), and applying the suggestion (`apply-impacts-paths-sync.ts`).

use std::{
    collections::{BTreeSet, HashSet},
    net::SocketAddr,
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Path, Request, State},
    http::header,
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::{types::Json as Stored, PgConnection};
use uuid::Uuid;

use super::{forward, length, object, read, Ctx};
use crate::{
    auth::ProjectAccess,
    engine::{self, EngineTx, Project},
    error::ApiError,
    forwarded,
    permissions::Action,
    rules::{
        drift_glob::is_governed_path, frontmatter_document::ParsedDoc, frontmatter_js::js_trim,
    },
    state::AppState,
    store::{self, audit, graph::GraphPublisher, StoreError},
};

/// The default body limit of Fastify.
const BODY_LIMIT: usize = 1024 * 1024;
/// SDD-072: a pattern is shared once this many commits of other work orders touch it...
const FOREIGN_COMMITS: usize = 3;
/// ...or once this many blueprints declare it.
const DECLARING_BLUEPRINTS: usize = 6;

pub(super) fn router() -> Router<AppState> {
    const PATH: &str =
        "/api/app/organizations/{org_slug}/projects/{project_slug}/documents/{doc_id}/impacts-paths";
    Router::new()
        .route(&format!("{PATH}/drift"), get(drift))
        .route(&format!("{PATH}/sync"), post(sync))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Drift {
    blueprint_id: String,
    current_patterns: Vec<String>,
    suggested_additions: Vec<String>,
    already_governed: Vec<Value>,
    based_on_commits: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Removal {
    pattern: String,
    matched_paths: BTreeSet<String>,
    foreign_commits: Vec<String>,
    also_declared_by: Vec<String>,
    drift_issue_count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Narrowing {
    blueprint_id: String,
    current_patterns: Vec<String>,
    suggested_removals: Vec<Removal>,
    based_on_commits: BTreeSet<String>,
}

type Commits = Vec<(String, Vec<String>)>;

/// The commits, of any trust, whose `Refs:` name one of these work orders.
async fn referencing(
    conn: &mut PgConnection,
    project: Uuid,
    work_orders: &[&str],
) -> Result<Commits, sqlx::Error> {
    if work_orders.is_empty() {
        return Ok(Vec::new());
    }
    sqlx::query_as("SELECT sha, files FROM commits WHERE project_id = $1 AND refs && $2")
        .bind(project)
        .bind(work_orders)
        .fetch_all(conn)
        .await
}

fn work_orders<'a>(docs: &'a [ParsedDoc], blueprint: &str) -> Vec<&'a str> {
    docs.iter()
        .filter(|d| d.node.label == "WorkOrder" && d.points_to("IMPLEMENTS", blueprint))
        .map(ParsedDoc::id)
        .collect()
}

fn others<'a>(docs: &'a [ParsedDoc], blueprint: &'a str) -> impl Iterator<Item = &'a ParsedDoc> {
    docs.iter()
        .filter(move |d| d.node.label == "Blueprint" && d.id() != blueprint)
}

/// The ids of the other blueprints that declare exactly `path`.
fn declaring(docs: &[ParsedDoc], blueprint: &str, path: &str) -> Vec<String> {
    let mut by: Vec<String> = others(docs, blueprint)
        .filter(|d| d.impacts_paths.iter().any(|p| p == path))
        .map(|d| d.id().to_owned())
        .collect();
    by.sort_unstable();
    by
}

fn matches(pattern: &str, file: &str) -> bool {
    is_governed_path(file, [pattern])
}

/// Files its work orders touched that no pattern of the blueprint covers.
async fn additions(
    conn: &mut PgConnection,
    project: Uuid,
    docs: &[ParsedDoc],
    blueprint: &ParsedDoc,
) -> Result<Drift, sqlx::Error> {
    let commits = referencing(conn, project, &work_orders(docs, blueprint.id())).await?;
    let patterns = &blueprint.impacts_paths;
    let mut touched: Vec<&String> = commits.iter().flat_map(|(_, files)| files).collect();
    touched.sort_unstable();
    touched.dedup();
    let mut suggested = Vec::new();
    let mut governed = Vec::new();
    for path in touched {
        if is_governed_path(path, patterns.iter().map(String::as_str)) {
            continue;
        }
        let by = declaring(docs, blueprint.id(), path);
        if by.is_empty() {
            suggested.push(path.clone());
        } else {
            governed.push(json!({ "path": path, "by": by }));
        }
    }
    let mut based_on: Vec<String> = commits.iter().map(|(sha, _)| sha.clone()).collect();
    based_on.sort_unstable();
    Ok(Drift {
        blueprint_id: blueprint.id().to_owned(),
        current_patterns: patterns.clone(),
        suggested_additions: suggested,
        already_governed: governed,
        based_on_commits: based_on,
    })
}

/// The files the stored reports found out of sync for this blueprint.
async fn out_of_sync(
    conn: &mut PgConnection,
    project: Uuid,
    blueprint: &str,
) -> Result<Vec<String>, sqlx::Error> {
    let results: Vec<Stored<Value>> = sqlx::query_scalar(
        "SELECT result FROM code_reports WHERE project_id = $1 ORDER BY created_at DESC LIMIT 200",
    )
    .bind(project)
    .fetch_all(conn)
    .await?;
    Ok(results
        .iter()
        .filter_map(|Stored(result)| result["issues"].as_array())
        .flatten()
        .filter(|i| i["kind"] == "code_out_of_sync" && i["nodeId"] == blueprint)
        .filter_map(|i| i["target"].as_str().map(str::to_owned))
        .collect())
}

/// The patterns nothing of its own work touches and that are in fact shared.
async fn removals(
    conn: &mut PgConnection,
    project: Uuid,
    docs: &[ParsedDoc],
    blueprint: &ParsedDoc,
) -> Result<Narrowing, sqlx::Error> {
    let id = blueprint.id();
    let mut narrowing = Narrowing {
        blueprint_id: id.to_owned(),
        current_patterns: blueprint.impacts_paths.clone(),
        suggested_removals: Vec::new(),
        based_on_commits: BTreeSet::new(),
    };
    let own = work_orders(docs, id);
    if own.is_empty() {
        return Ok(narrowing);
    }
    let foreign: Vec<&str> = others(docs, id)
        .flat_map(|d| work_orders(docs, d.id()))
        .filter(|wo| !own.contains(wo))
        .collect();
    let own = referencing(conn, project, &own).await?;
    let own_shas: HashSet<&str> = own.iter().map(|(sha, _)| sha.as_str()).collect();
    let mut foreign = referencing(conn, project, &foreign).await?;
    foreign.retain(|(sha, _)| !own_shas.contains(sha.as_str()));
    let targets = out_of_sync(conn, project, id).await?;

    let mut patterns = blueprint.impacts_paths.clone();
    patterns.sort_unstable();
    for pattern in patterns {
        let hit = |file: &&String| matches(&pattern, file);
        if own.iter().flat_map(|(_, files)| files).any(|f| hit(&f)) {
            continue;
        }
        let touching: Vec<&(String, Vec<String>)> = foreign
            .iter()
            .filter(|(_, files)| files.iter().any(|f| hit(&f)))
            .collect();
        let also = declaring(docs, id, &pattern);
        if touching.len() < FOREIGN_COMMITS && also.len() + 1 < DECLARING_BLUEPRINTS {
            continue;
        }
        let mut shas: Vec<String> = touching.iter().map(|(sha, _)| sha.clone()).collect();
        shas.sort_unstable();
        narrowing.suggested_removals.push(Removal {
            matched_paths: touching
                .iter()
                .flat_map(|(_, files)| files)
                .filter(hit)
                .cloned()
                .collect(),
            foreign_commits: shas,
            also_declared_by: also,
            drift_issue_count: targets.iter().filter(hit).count(),
            pattern,
        });
    }
    narrowing.based_on_commits = own
        .iter()
        .chain(&foreign)
        .map(|(sha, _)| sha.clone())
        .collect();
    Ok(narrowing)
}

/// `None` when there is no such blueprint.
async fn suggestion(
    conn: &mut PgConnection,
    project: &Project,
    id: &str,
) -> Result<Option<(Drift, Narrowing)>, StoreError> {
    let docs = engine::scan(conn, project).await?.docs;
    let Some(blueprint) = docs
        .iter()
        .find(|d| d.id() == id && d.node.label == "Blueprint")
    else {
        return Ok(None);
    };
    let drift = additions(conn, project.id, &docs, blueprint).await?;
    let narrowing = removals(conn, project.id, &docs, blueprint).await?;
    Ok(Some((drift, narrowing)))
}

/// `getImpactsPathsDrift` of the documents port, for the MCP tool.
pub(crate) async fn impacts_paths_drift(
    state: &AppState,
    access: &ProjectAccess,
    blueprint: &str,
) -> Result<Option<Value>, ApiError> {
    let project = project(state, access).await.map_err(ApiError::internal)?;
    let mut tx = store::tenant(state.pool(), &access.org_id).await?;
    let found = suggestion(&mut tx, &project, blueprint)
        .await
        .map_err(ApiError::internal)?;
    let Some((drift, narrowing)) = found else {
        return Ok(None);
    };
    let mut drift = serde_json::to_value(drift).map_err(ApiError::internal)?;
    let removals = narrowing.suggested_removals;
    drift["suggestedRemovals"] = serde_json::to_value(removals).map_err(ApiError::internal)?;
    Ok(Some(drift))
}

async fn project(state: &AppState, access: &ProjectAccess) -> Result<Project, StoreError> {
    let id = access
        .project_id
        .parse()
        .map_err(|_| StoreError::Refused("not a project id".to_owned()))?;
    Project::load(state.pool(), &access.org_id, id).await
}

async fn drift(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path((_, _, doc_id)): Path<(String, String, String)>,
) -> Response {
    if let Err(refused) = access.require(Action::View) {
        return refused.into_response();
    }
    let found = async {
        let project = project(&state, &access).await?;
        let mut tx = store::tenant(state.pool(), &access.org_id).await?;
        suggestion(&mut tx, &project, &doc_id).await
    };
    match found.await {
        Ok(Some((drift, narrowing))) => {
            Json(json!({ "drift": drift, "narrowing": narrowing })).into_response()
        }
        Ok(None) => ApiError::not_found().into_response(),
        Err(error) => ApiError::internal(error).into_response(),
    }
}

#[allow(clippy::struct_field_names)] // the names of the request
pub(crate) struct Expected {
    expected_suggestion: Vec<String>,
    expected_removals: Option<Vec<String>>,
    reason: String,
}

impl Expected {
    /// `None` when the route would refuse it.
    pub(crate) fn new(additions: Vec<String>, removals: Vec<String>, reason: &str) -> Option<Self> {
        let expected = Self {
            expected_suggestion: additions,
            expected_removals: Some(removals),
            reason: reason.to_owned(),
        };
        expected.holds().then_some(expected)
    }

    /// `syncImpactsPathsInputSchema`.
    fn from(body: &Map<String, Value>) -> Option<Self> {
        let list = |value: &Value| -> Option<Vec<String>> {
            let items = value.as_array()?.iter();
            items.map(|item| item.as_str().map(str::to_owned)).collect()
        };
        let removals = match body.get("expectedRemovals") {
            Some(value) => Some(list(value)?),
            None => None,
        };
        let expected = Self {
            expected_suggestion: list(body.get("expectedSuggestion")?)?,
            expected_removals: removals,
            reason: body.get("reason")?.as_str()?.to_owned(),
        };
        expected.holds().then_some(expected)
    }

    fn holds(&self) -> bool {
        let patterns = |list: &[String]| list.iter().all(|p| !p.is_empty());
        patterns(&self.expected_suggestion)
            && self.expected_removals.as_deref().is_none_or(patterns)
            && length(js_trim(&self.reason), 1, 2000)
    }
}

enum Outcome {
    Applied(Vec<String>),
    /// With the code the tool answers it with.
    Refused(&'static str, ApiError),
    /// Only Node can write a blueprint open in an editor.
    Node,
    /// The commit was tried and failed: it may have happened.
    Failed(StoreError),
}

/// What became of the sync of the tool.
pub(crate) enum Synced {
    Applied(Vec<String>),
    /// Nothing was written: the code and message of the tool's refusal.
    Refused(&'static str, String),
    /// Nothing was written and Node has to answer.
    Node,
}

/// The sync of the MCP tool: the write of the route, with `also` audited in the same transaction.
/// `Err` when the write may have happened.
pub(crate) async fn sync_impacts_paths(
    state: &AppState,
    access: &ProjectAccess,
    doc_id: &str,
    expected: &Expected,
    also: Vec<audit::Entry>,
) -> Result<Synced, ApiError> {
    let entry = audit::Entry {
        actor_type: "user".to_owned(),
        actor_id: access.user_id.clone(),
        action: "document.impacts_paths_synced".to_owned(),
        target: doc_id.to_owned(),
        ..audit::Entry::default()
    };
    match apply(
        state,
        state.graph_publisher(),
        access,
        expected,
        entry,
        &also,
    )
    .await
    {
        Ok(Outcome::Applied(paths)) => Ok(Synced::Applied(paths)),
        Ok(Outcome::Failed(error)) | Err(error) => Err(ApiError::internal(error)),
        Ok(Outcome::Refused(code, error)) => {
            let message = if code == "not_found" {
                format!("{doc_id} is not a published Blueprint of this project")
            } else {
                error.message().to_owned()
            };
            Ok(Synced::Refused(code, message))
        }
        Ok(Outcome::Node) => Ok(Synced::Node),
    }
}

async fn sync(
    State(state): State<AppState>,
    Extension(ctx): Extension<Ctx>,
    access: ProjectAccess,
    Path((_, _, doc_id)): Path<(String, String, String)>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
) -> Response {
    if let Err(refused) = access.require(Action::SyncImpactsPaths) {
        return refused.into_response();
    }
    let (parts, body) = request.into_parts();
    let body = match read(body, BODY_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let expected = match object(&parts.headers, &body, "invalid body") {
        Ok(object) => Expected::from(&object),
        Err(refused) => return refused,
    };
    let Some(expected) = expected else {
        return ApiError::validation("invalid body").into_response();
    };
    let ip = forwarded::client_ip(&parts.headers, peer.ip(), ctx.trust_proxy).to_string();
    let user_agent = parts
        .headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok());
    let entry = audit::Entry {
        actor_type: "user".to_owned(),
        actor_id: access.user_id.clone(),
        action: "document.impacts_paths_synced".to_owned(),
        target: doc_id,
        ip: Some(ip),
        user_agent: user_agent.map(str::to_owned),
        ..audit::Entry::default()
    };
    match apply(&state, ctx.graph.as_ref(), &access, &expected, entry, &[]).await {
        Ok(Outcome::Applied(paths)) => Json(json!({ "impactsPaths": paths })).into_response(),
        Ok(Outcome::Refused(_, refused)) => refused.into_response(),
        Ok(Outcome::Node) => forward(&ctx, parts, body).await,
        Ok(Outcome::Failed(error)) | Err(error) => ApiError::internal(error).into_response(),
    }
}

fn same(found: impl Iterator<Item = String>, expected: &[String]) -> bool {
    let mut found: Vec<String> = found.collect();
    let mut expected = expected.to_vec();
    found.sort_unstable();
    expected.sort_unstable();
    found == expected
}

/// The write and its audit entry, in one transaction.
async fn apply(
    state: &AppState,
    graph: Option<&GraphPublisher>,
    access: &ProjectAccess,
    expected: &Expected,
    mut entry: audit::Entry,
    also: &[audit::Entry],
) -> Result<Outcome, StoreError> {
    let project = project(state, access).await?;
    let mut tx = EngineTx::begin(state.pool(), project.clone()).await?;
    let id = entry.target.clone();
    let open = store::documents::find(tx.conn(), project.id, &id)
        .await?
        .is_some_and(|row| row.origin == "collab");
    if open || graph.is_none() {
        return Ok(Outcome::Node);
    }
    let Some((drift, narrowing)) = suggestion(tx.conn(), &project, &id).await? else {
        return Ok(Outcome::Refused("not_found", ApiError::not_found()));
    };
    let removals = expected.expected_removals.as_deref().unwrap_or_default();
    let changed = |what: &str| {
        let message = format!("{id}'s suggested impacts_paths {what} changed since you last fetched them; reload and try again");
        Ok(Outcome::Refused(
            "suggestion_changed",
            ApiError::conflict(message),
        ))
    };
    let added = drift.suggested_additions;
    if !same(added.iter().cloned(), &expected.expected_suggestion) {
        return changed("additions");
    }
    let removable = narrowing.suggested_removals.into_iter().map(|r| r.pattern);
    if !same(removable, removals) {
        return changed("removals");
    }
    if added.is_empty() && removals.is_empty() {
        let message = format!("{id} has no suggested impacts_paths additions to apply");
        return Ok(Outcome::Refused(
            "nothing_to_apply",
            ApiError::conflict(message),
        ));
    }
    let mut next: BTreeSet<String> = drift.current_patterns.into_iter().collect();
    next.extend(added.iter().cloned());
    next.retain(|pattern| !removals.contains(pattern));
    let next: Vec<String> = next.into_iter().collect();

    let fields = Map::from_iter([("impacts_paths".to_owned(), Value::from(next.clone()))]);
    let written = tx.update_document(&id, &fields).await?;
    entry.project_id = Some(project.id);
    entry.metadata = Map::from_iter([
        ("reason".to_owned(), js_trim(&expected.reason).into()),
        ("added".to_owned(), added.into()),
        ("removed".to_owned(), removals.to_vec().into()),
        ("nextImpactsPaths".to_owned(), next.into()),
    ]);
    // The MCP's row of the call goes before the change's, and the tool's after, as in Node.
    let (before, after) = also.split_at(also.len().min(1));
    for row in before.iter().chain([&entry]).chain(after) {
        audit::record(tx.conn(), row).await?;
    }
    if let Err(error) = tx.commit(graph).await {
        return Ok(Outcome::Failed(error));
    }
    Ok(Outcome::Applied(written.impacts_paths))
}
