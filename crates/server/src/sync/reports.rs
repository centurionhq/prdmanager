//! `POST .../code-reports` (`code-reports.ts`): the only way drift is computed from what CI or
//! `prdm sync` report. Idempotent by project, token and `Idempotency-Key`.

use std::{
    collections::{BTreeMap, HashSet},
    fmt::Write,
};

use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::{header::HeaderName, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::{types::Json as Stored, PgConnection};
use uuid::Uuid;

use super::{
    baseline, forward, governance::is_sha, is_doc_id, length, limit, read, refusal, strict,
    token_project, Ctx,
};
use crate::{
    auth::{BearerAuth, Scope, Token},
    engine::Project,
    error::ApiError,
    orgs::Settings,
    permissions::Action,
    rules::{
        drift::{self, CodeRef, Commit, GovernWarning, Input, Severity},
        scan::scan_contents,
    },
    state::AppState,
    store::{self, code_state, documents, StoreError},
};

/// `MAX_CODE_REPORT_BODY_BYTES`.
const BODY_LIMIT: usize = 16 * 1024 * 1024;
/// `DEFAULT_CODE_REPORT_RATE_LIMIT_PER_MINUTE`.
const PER_MINUTE: u32 = 30;
/// `GITHUB_OIDC_TOKEN_HEADER`.
const OIDC_HEADER: HeaderName = HeaderName::from_static("x-prdm-github-oidc-token");

pub(super) fn router() -> Router<AppState> {
    Router::new().route(
        "/api/v1/projects/{graph_project_id}/code-reports",
        post(code_report),
    )
}

/// `codeReportRequestSchema`.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Report {
    schema_version: u64,
    pub(super) client: Client,
    pub(super) branch: String,
    pub(super) head_sha: String,
    docs_graph_version: String,
    pub(super) impacts_hashes: BTreeMap<String, String>,
    pub(super) governed: Vec<Entry>,
    pub(super) governed_warnings: Vec<Warning>,
    pub(super) commits: Vec<ReportedCommit>,
    dirty: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Client {
    prdm_version: String,
    pub(super) hash_algo_version: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Entry {
    pub(super) blueprint_id: String,
    pub(super) refs: Vec<Ref>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ref {
    pub(super) key: String,
    pub(super) path: String,
    pub(super) symbol: Option<String>,
    pub(super) hash: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Warning {
    blueprint_id: String,
    message: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ReportedCommit {
    pub(super) sha: String,
    pub(super) parents: Vec<String>,
    author: String,
    date: String,
    subject: String,
    refs: Vec<String>,
    files: Vec<String>,
}

fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `z.iso.datetime()`, to the millisecond as `new Date`.
fn instant(text: &str) -> Option<DateTime<Utc>> {
    if text.as_bytes().get(10) != Some(&b'T') || !text.ends_with('Z') {
        return None;
    }
    let at = DateTime::parse_from_rfc3339(text).ok()?;
    DateTime::from_timestamp_millis(at.timestamp_millis())
}

impl Report {
    /// The limits of the schema.
    fn holds(&self) -> bool {
        let paths = |list: &[String], max| {
            list.len() <= max && list.iter().all(|path| length(path, 0, 1000))
        };
        let governed = |entry: &Entry| {
            is_doc_id(&entry.blueprint_id)
                && entry.refs.len() <= 2000
                && entry.refs.iter().all(|code| {
                    length(&code.key, 1, 500)
                        && length(&code.path, 1, 1000)
                        && code.symbol.as_ref().is_none_or(|s| length(s, 0, 500))
                        && code.hash.as_deref().is_none_or(is_hash)
                })
        };
        let commit = |commit: &ReportedCommit| {
            is_sha(&commit.sha)
                && commit.parents.len() <= 32
                && commit.parents.iter().all(|sha| is_sha(sha))
                && length(&commit.author, 1, 200)
                && instant(&commit.date).is_some()
                && length(&commit.subject, 0, 2000)
                && commit.refs.len() <= 200
                && commit.refs.iter().all(|id| length(id, 0, 200))
                && paths(&commit.files, 5000)
        };
        self.schema_version == 1
            && length(&self.client.prdm_version, 1, 50)
            && self.client.hash_algo_version > 0
            && length(&self.branch, 1, 255)
            && is_sha(&self.head_sha)
            && !self.docs_graph_version.is_empty()
            && self.docs_graph_version.bytes().all(|b| b.is_ascii_digit())
            && self
                .impacts_hashes
                .iter()
                .all(|(id, hash)| is_doc_id(id) && is_hash(hash))
            && self.governed.len() <= 5000
            && self.governed.iter().all(governed)
            && self.governed_warnings.len() <= 2000
            && self
                .governed_warnings
                .iter()
                .all(|w| is_doc_id(&w.blueprint_id) && length(&w.message, 1, 2000))
            && self.commits.len() <= 2000
            && self.commits.iter().all(commit)
            && self.dirty.iter().all(|path| !path.is_empty())
            && paths(&self.dirty, 5000)
    }

    /// `codeReportToDriftInput`: a blueprint named twice keeps what it was given last.
    fn drift_input(&self, input: &mut Input) {
        for entry in &self.governed {
            let refs: Vec<CodeRef> = entry
                .refs
                .iter()
                .map(|code| CodeRef {
                    key: code.key.clone(),
                    path: code.path.clone(),
                    symbol: code.symbol.clone(),
                    hash: code.hash.clone(),
                })
                .collect();
            let id = &entry.blueprint_id;
            match input.governed.iter_mut().find(|(known, _)| known == id) {
                Some((_, known)) => *known = refs,
                None => input.governed.push((id.clone(), refs)),
            }
        }
        input.govern_warnings = self
            .governed_warnings
            .iter()
            .map(|warning| GovernWarning {
                blueprint_id: warning.blueprint_id.clone(),
                message: warning.message.clone(),
            })
            .collect();
        input.commits = self
            .commits
            .iter()
            .map(|commit| Commit {
                sha: commit.sha.clone(),
                parents: commit.parents.clone(),
                author: commit.author.clone(),
                date: commit.date.clone(),
                subject: commit.subject.clone(),
                refs: commit.refs.clone(),
                files: commit.files.clone(),
                trust: None,
            })
            .collect();
        input.dirty = self.dirty.iter().cloned().collect::<HashSet<_>>();
    }
}

async fn code_report(
    State(state): State<AppState>,
    State(auth): State<BearerAuth>,
    Extension(ctx): Extension<Ctx>,
    token: Token,
    Path(graph_project_id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, body) = request.into_parts();
    let project = token_project(
        &state,
        &auth,
        &parts.headers,
        &token,
        Scope::ReportsWrite,
        &graph_project_id,
        Some(Action::ReportCodePreview),
    );
    let project = match project.await {
        Ok(project) => project,
        Err(refused) => return refused,
    };
    if let Err(refused) = limit(&ctx.reports, &token.token_id, PER_MINUTE) {
        return refused;
    }
    let body = match read(body, BODY_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let key = joined(&parts.headers, "idempotency-key");
    if key.is_empty() {
        return ApiError::validation("missing Idempotency-Key header").into_response();
    }
    match answer(&state, &ctx, &token, project, &key, &parts.headers, &body).await {
        Ok(Some(response)) => response,
        Ok(None) => forward(&ctx, parts, body).await,
        Err(error) => ApiError::internal(error).into_response(),
    }
}

/// As Node reads a header it does not know: bytes as latin1, repeated ones joined.
fn joined(headers: &HeaderMap, name: &str) -> String {
    let latin1 = |value: &axum::http::HeaderValue| -> String {
        value
            .as_bytes()
            .iter()
            .map(|byte| char::from(*byte))
            .collect()
    };
    let values: Vec<String> = headers.get_all(name).iter().map(latin1).collect();
    values.join(", ")
}

fn mismatch() -> Response {
    let body = json!({ "error": "idempotency_mismatch" });
    (StatusCode::UNPROCESSABLE_ENTITY, Json(body)).into_response()
}

const STORED: &str = "SELECT body_sha256, result FROM code_reports \
    WHERE project_id = $1 AND token_id = $2::uuid AND idempotency_key = $3";

async fn stored(
    conn: &mut PgConnection,
    project: Uuid,
    token: &str,
    key: &str,
) -> Result<Option<(String, Stored<Value>)>, sqlx::Error> {
    sqlx::query_as(STORED)
        .bind(project)
        .bind(token)
        .bind(key)
        .fetch_optional(conn)
        .await
}

fn replay(sha: &str, (stored_sha, Stored(result)): (String, Stored<Value>)) -> Response {
    if stored_sha == sha {
        Json(result).into_response()
    } else {
        mismatch()
    }
}

/// `None`: Node has to answer it, and nothing has been written.
async fn answer(
    state: &AppState,
    ctx: &Ctx,
    token: &Token,
    project: Uuid,
    key: &str,
    headers: &HeaderMap,
    body: &[u8],
) -> Result<Option<Response>, StoreError> {
    // Node reads the body as text before anything, replacing what is not UTF-8.
    let body = String::from_utf8_lossy(body);
    let body = body.as_bytes();
    let mut sha = String::new();
    for byte in Sha256::digest(body) {
        let _ = write!(sha, "{byte:02x}");
    }
    let mut tx = store::tenant(state.pool(), &token.org_id).await?;
    if let Some(found) = stored(&mut tx, project, &token.token_id, key).await? {
        return Ok(Some(replay(&sha, found)));
    }
    let Some(report) = strict::<Report>(headers, body).filter(Report::holds) else {
        return Ok(Some(refusal(headers, body, "invalid code report body")));
    };
    let (version, Stored(settings)): (i64, Stored<Value>) =
        sqlx::query_as("SELECT graph_version, settings FROM projects WHERE id = $1")
            .bind(project)
            .fetch_one(&mut *tx)
            .await?;
    if report.docs_graph_version != version.to_string() {
        let body = json!({ "error": "docs_outdated", "currentGraphVersion": version.to_string() });
        return Ok(Some((StatusCode::CONFLICT, Json(body)).into_response()));
    }
    let settings = Settings::deserialize(settings)
        .map_err(|error| StoreError::Refused(format!("invalid project settings: {error}")))?;

    let oidc = joined(headers, OIDC_HEADER.as_str());
    let ci = (!oidc.is_empty()).then(|| baseline::candidate(token, &settings, &report));
    let ci = ci.flatten();
    if ci.is_some()
        && (ctx.graph.is_none()
            || baseline::open_work_order(&mut tx, project, state.live_docs()).await?)
    {
        return Ok(None);
    }
    drop(tx);

    let project = Project::load(state.pool(), &token.org_id, project).await?;
    let trusted = match ci {
        Some(ci) => baseline::verified(state, ctx, &ci, &oidc, &report).await?,
        None => false,
    };
    let done = if trusted {
        baseline::write(state, ctx, &token.token_id, &project, &report).await?
    } else {
        let mut tx = store::tenant(state.pool(), &token.org_id).await?;
        let result = result(&mut tx, &project, "preview", &report).await?;
        upsert_commits(&mut tx, project.id, &token.token_id, "preview", &report).await?;
        tx.commit().await?;
        Some(result)
    };
    let Some(result) = done else {
        let body = json!({ "error": "force_push_requires_admin_override" });
        return Ok(Some((StatusCode::CONFLICT, Json(body)).into_response()));
    };
    let mode = if trusted { "baseline" } else { "preview" };
    record(state, token, project.id, key, &sha, mode, &report, result)
        .await
        .map(Some)
}

/// What the report finds against the published documents and the baseline as they are now.
pub(super) async fn result(
    conn: &mut PgConnection,
    project: &Project,
    mode: &str,
    report: &Report,
) -> Result<Value, StoreError> {
    let mut input = preview_input(conn, project).await?;
    report.drift_input(&mut input);
    let issues = drift::detect(&input).issues;
    Ok(json!({
        "mode": mode,
        "reportId": Uuid::new_v4(),
        "headSha": report.head_sha,
        "hasBlockingIssues": issues.iter().any(|i| i.severity == Severity::Error),
        "issues": issues,
    }))
}

/// The published documents and the stored baseline.
async fn preview_input(conn: &mut PgConnection, project: &Project) -> Result<Input, StoreError> {
    let rows = documents::list(conn, project.id).await?;
    let published = rows
        .iter()
        .filter(|row| row.workflow_state == "published")
        .filter_map(|row| Some((row.source_path.as_str(), row.published_raw.as_deref()?)));
    Ok(Input {
        docs: scan_contents(published).docs,
        baseline: code_state::baseline(conn, project.id).await?,
        grandfathered: project.grandfathered.clone(),
        ..Input::default()
    })
}

/// The reported commits with their trust: a preview never touches what a baseline said.
pub(super) async fn upsert_commits(
    conn: &mut PgConnection,
    project: Uuid,
    token: &str,
    trust: &str,
    report: &Report,
) -> Result<(), sqlx::Error> {
    let (set_trust, only) = match trust {
        "baseline" => ("trust = 'baseline', ", ""),
        _ => ("", " WHERE commits.trust <> 'baseline'"),
    };
    let statement = format!(
        "INSERT INTO commits (project_id, org_id, sha, trust, reporter_token_id, author, date, \
         subject, refs, files, parents, branches) VALUES ($1, \
         NULLIF(current_setting('app.org_id', true), ''), $2, $3::commit_trust, $4::uuid, $5, $6, \
         $7, $8, $9, $10, ARRAY[$11::text]) ON CONFLICT (project_id, sha) DO UPDATE SET {set_trust}\
         reporter_token_id = excluded.reporter_token_id, author = excluded.author, \
         date = excluded.date, subject = excluded.subject, refs = excluded.refs, \
         files = excluded.files, parents = excluded.parents, branches = (SELECT \
         array_agg(DISTINCT b) FROM unnest(commits.branches || excluded.branches) b){only}"
    );
    for commit in &report.commits {
        sqlx::query(&statement)
            .bind(project)
            .bind(&commit.sha)
            .bind(trust)
            .bind(token)
            .bind(&commit.author)
            .bind(instant(&commit.date))
            .bind(&commit.subject)
            .bind(&commit.refs)
            .bind(&commit.files)
            .bind(&commit.parents)
            .bind(&report.branch)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// Keeps the answer under its key. Who lost a race for the key gets what the winner stored.
#[allow(clippy::too_many_arguments)]
async fn record(
    state: &AppState,
    token: &Token,
    project: Uuid,
    key: &str,
    sha: &str,
    mode: &str,
    report: &Report,
    result: Value,
) -> Result<Response, StoreError> {
    let mut tx = store::tenant(state.pool(), &token.org_id).await?;
    let inserted = sqlx::query(
        "INSERT INTO code_reports (project_id, org_id, token_id, idempotency_key, body_sha256, \
         mode, head_sha, branch, result) VALUES ($1, $2, $3::uuid, $4, $5, \
         $6::code_report_mode, $7, $8, $9) \
         ON CONFLICT (project_id, token_id, idempotency_key) DO NOTHING",
    )
    .bind(project)
    .bind(&token.org_id)
    .bind(&token.token_id)
    .bind(key)
    .bind(sha)
    .bind(mode)
    .bind(&report.head_sha)
    .bind(&report.branch)
    .bind(Stored(&result))
    .execute(&mut *tx)
    .await?
    .rows_affected();
    let response = match stored(&mut tx, project, &token.token_id, key).await? {
        Some(found) if inserted == 0 => replay(sha, found),
        _ => Json(result).into_response(),
    };
    tx.commit().await?;
    Ok(response)
}
