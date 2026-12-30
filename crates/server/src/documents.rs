//! Reads of documents and their versions, as `packages/server/src/api/documents.ts` and
//! `documents-versions.ts` answer them (SDD-176 phase 2).

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Serialize, Serializer};
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};
use tokio::sync::Semaphore;

use crate::{
    auth::ProjectAccess, error::ApiError, permissions::Action, query::Query, state::AppState,
};

const DOCUMENTS: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/documents";

/// `DOCUMENT_KINDS` and `DOCUMENT_WORKFLOW_STATES` of `packages/contracts`.
const KINDS: &[&str] = &["MRD", "PRD", "FR", "BC", "SDD", "ADR", "WO", "ART", "FB"];
const WORKFLOW_STATES: &[&str] = &["draft", "in_review", "published", "archived"];

/// Page of the version list: default and largest `limit`.
const DEFAULT_VERSIONS: i64 = 20;
const MAX_VERSIONS: i64 = 100;

/// Cells of the table a diff may need, 4 bytes each. Node has no limit and runs out of memory.
const MAX_DIFF_CELLS: usize = 32_000_000;

/// One table at a time, so that requests sent together cannot add up to any amount of memory.
static DIFFS: Semaphore = Semaphore::const_new(1);

const SUMMARY: &str =
    "SELECT id::text AS id, doc_id, kind::text AS kind, title, origin::text AS origin, \
     workflow_state::text AS workflow_state, source_path, updated_at";

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route(DOCUMENTS, get(list))
        .route(&format!("{DOCUMENTS}/{{doc_id}}"), get(detail))
        .route(&format!("{DOCUMENTS}/{{doc_id}}/versions"), get(versions))
        .route(
            &format!("{DOCUMENTS}/{{doc_id}}/versions/{{version_no}}/diff"),
            get(diff),
        )
}

/// `Date.prototype.toISOString`.
pub(crate) fn iso<S: Serializer>(at: &DateTime<Utc>, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&at.to_rfc3339_opts(SecondsFormat::Millis, true))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Summary {
    id: String,
    doc_id: String,
    kind: String,
    title: String,
    origin: String,
    workflow_state: String,
    source_path: String,
    #[serde(serialize_with = "iso")]
    updated_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Document {
    #[serde(flatten)]
    #[sqlx(flatten)]
    summary: Summary,
    #[sqlx(skip)]
    latest_version: Option<Version>,
    published_version_id: Option<String>,
    published_raw: Option<String>,
    published_content_hash: Option<String>,
    last_validation: Option<Value>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_field_names)]
struct Version {
    id: String,
    version_no: i32,
    label: Option<String>,
    reason: String,
    /// Absent from the list, which never reads it.
    #[serde(skip_serializing_if = "Option::is_none")]
    rendered_markdown: Option<String>,
    frontmatter: Value,
    content_hash: String,
    contributors: Vec<String>,
    #[serde(serialize_with = "iso")]
    created_at: DateTime<Utc>,
}

/// A query of the versions of the document `$1` of the organization `$2`.
fn versions_sql(markdown: &str, rest: &str) -> String {
    format!(
        "SELECT id::text AS id, version_no, label, reason::text AS reason, \
                {markdown} AS rendered_markdown, frontmatter, content_hash, contributors, created_at \
         FROM document_versions WHERE document_id = $1::uuid AND org_id = $2 {rest}"
    )
}

/// The document `doc_id` of the project, or the 404 of Node.
async fn find(
    tx: &mut Transaction<'static, Postgres>,
    access: &ProjectAccess,
    doc_id: &str,
) -> Result<Document, ApiError> {
    let sql = format!(
        "{SUMMARY}, published_version_id::text AS published_version_id, published_raw, \
         published_content_hash, last_validation \
         FROM documents WHERE project_id = $1::uuid AND org_id = $2 AND doc_id = $3"
    );
    sqlx::query_as(&sql)
        .bind(&access.project_id)
        .bind(&access.org_id)
        .bind(doc_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(ApiError::not_found)
}

async fn list(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let kind = query.choice("kind", KINDS)?;
    let workflow_state = query.choice("workflowState", WORKFLOW_STATES)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let sql = format!(
        "{SUMMARY} FROM documents WHERE project_id = $1::uuid AND org_id = $2 \
           AND ($3::text IS NULL OR kind = $3::text::document_kind) \
           AND ($4::text IS NULL OR workflow_state = $4::text::document_workflow_state)"
    );
    let documents: Vec<Summary> = sqlx::query_as(&sql)
        .bind(&access.project_id)
        .bind(&access.org_id)
        .bind(kind)
        .bind(workflow_state)
        .fetch_all(&mut *tx)
        .await?;
    Ok(Json(json!({ "documents": documents })))
}

async fn detail(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path((_, _, doc_id)): Path<(String, String, String)>,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let mut tx = state.tenant(&access.org_id).await?;
    Ok(Json(detail_of(&mut tx, &access, &doc_id).await?))
}

/// `{document}` with its latest version, as the transaction sees it.
pub(crate) async fn detail_of(
    tx: &mut Transaction<'static, Postgres>,
    access: &ProjectAccess,
    doc_id: &str,
) -> Result<Value, ApiError> {
    let mut document = find(tx, access, doc_id).await?;
    let sql = versions_sql("rendered_markdown", "ORDER BY version_no DESC LIMIT 1");
    document.latest_version = sqlx::query_as(&sql)
        .bind(&document.summary.id)
        .bind(&access.org_id)
        .fetch_optional(&mut **tx)
        .await?;
    Ok(json!({ "document": document }))
}

/// Never refuses the query: a `limit` or `offset` that makes no sense falls back to the default.
async fn versions(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path((_, _, doc_id)): Path<(String, String, String)>,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let document = find(&mut tx, &access, &doc_id).await?;
    let limit = query
        .parse_int("limit")
        .filter(|limit| *limit > 0)
        .map_or(DEFAULT_VERSIONS, |limit| limit.min(MAX_VERSIONS));
    let offset = query
        .parse_int("offset")
        .filter(|offset| *offset >= 0)
        .unwrap_or(0);
    let sql = versions_sql("NULL::text", "ORDER BY version_no DESC LIMIT $3 OFFSET $4");
    let versions: Vec<Version> = sqlx::query_as(&sql)
        .bind(&document.summary.id)
        .bind(&access.org_id)
        .bind(limit)
        .bind(offset)
        .fetch_all(&mut *tx)
        .await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM document_versions WHERE document_id = $1::uuid AND org_id = $2",
    )
    .bind(&document.summary.id)
    .bind(&access.org_id)
    .fetch_one(&mut *tx)
    .await?;
    Ok(Json(
        json!({ "versions": versions, "total": total, "limit": limit, "offset": offset }),
    ))
}

/// `Number.parseInt(value, 10)`.
pub(crate) fn parse_int(value: &str) -> Option<i64> {
    let pair = form_urlencoded::Serializer::new(String::new())
        .append_pair("v", value)
        .finish();
    Query::parse(&pair).parse_int("v")
}

async fn diff(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path((_, _, doc_id, version_no)): Path<(String, String, String, String)>,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let document = find(&mut tx, &access, &doc_id).await?;
    let (Some(to), Some(from)) = (parse_int(&version_no), query.parse_int("against")) else {
        return Err(ApiError::validation(
            "versionNo and against must be integers",
        ));
    };
    let sql = versions_sql("rendered_markdown", "AND version_no = ANY($3::bigint[])");
    let rows: Vec<Version> = sqlx::query_as(&sql)
        .bind(&document.summary.id)
        .bind(&access.org_id)
        .bind(vec![from, to])
        .fetch_all(&mut *tx)
        .await?;
    drop(tx);
    let find_version = |wanted: i64| rows.iter().find(|row| i64::from(row.version_no) == wanted);
    let (Some(from), Some(to)) = (find_version(from), find_version(to)) else {
        return Err(ApiError::not_found());
    };
    let text = |version: &Version| version.rendered_markdown.clone().unwrap_or_default();
    let (before, after) = (text(from), text(to));
    let permit = DIFFS.acquire().await.map_err(ApiError::internal)?;
    let diff = tokio::task::spawn_blocking(move || {
        // Held by the computation itself: it goes on even if the client leaves.
        let _permit = permit;
        diff_lines(&before, &after).map(|ops| json!(ops))
    })
    .await
    .map_err(ApiError::internal)?
    .ok_or_else(|| ApiError::payload_too_large("the versions are too large to compare"))?;
    Ok(Json(json!({ "from": from, "to": to, "diff": diff })))
}

#[derive(Serialize)]
struct LineOp<'a> {
    r#type: &'static str,
    line: &'a str,
}

/// `diffLines` of `packages/collab`: the same operations, ties included. `None` over
/// [`MAX_DIFF_CELLS`].
fn diff_lines<'a>(a: &'a str, b: &'a str) -> Option<Vec<LineOp<'a>>> {
    let lines = |text: &'a str| match text {
        "" => Vec::new(),
        _ => text.split('\n').collect::<Vec<_>>(),
    };
    let (a, b) = (lines(a), lines(b));
    let op = |r#type, line| LineOp { r#type, line };
    // The lines both start with are equal in any case and need no table.
    let common = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let mut ops: Vec<_> = a[..common].iter().map(|line| op("equal", line)).collect();
    let (a, b) = (&a[common..], &b[common..]);

    // `table[i * width + j]`: length of the longest common subsequence of `a[i..]` and `b[j..]`.
    let width = b.len() + 1;
    let cells = (a.len() + 1)
        .checked_mul(width)
        .filter(|cells| *cells <= MAX_DIFF_CELLS)?;
    let mut table = vec![0_u32; cells];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            table[i * width + j] = if a[i] == b[j] {
                table[(i + 1) * width + j + 1] + 1
            } else {
                table[(i + 1) * width + j].max(table[i * width + j + 1])
            };
        }
    }

    let (mut i, mut j) = (0, 0);
    while i < a.len() && j < b.len() {
        if a[i] == b[j] {
            ops.push(op("equal", a[i]));
            i += 1;
            j += 1;
        } else if table[(i + 1) * width + j] >= table[i * width + j + 1] {
            ops.push(op("removed", a[i]));
            i += 1;
        } else {
            ops.push(op("added", b[j]));
            j += 1;
        }
    }
    ops.extend(a[i..].iter().map(|line| op("removed", line)));
    ops.extend(b[j..].iter().map(|line| op("added", line)));
    Some(ops)
}
