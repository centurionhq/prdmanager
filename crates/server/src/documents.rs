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

use crate::{
    auth::ProjectAccess, error::ApiError, permissions::Action, query::Query, state::AppState,
};

const DOCUMENTS: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/documents";

/// `DOCUMENT_KINDS` and `DOCUMENT_WORKFLOW_STATES` of `packages/contracts`.
const KINDS: &[&str] = &["MRD", "PRD", "FR", "BC", "SDD", "ADR", "WO", "ART", "FB"];
const WORKFLOW_STATES: &[&str] = &["draft", "in_review", "published", "archived"];

const SUMMARY: &str =
    "SELECT id::text AS id, doc_id, kind::text AS kind, title, origin::text AS origin, \
     workflow_state::text AS workflow_state, source_path, updated_at";

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route(DOCUMENTS, get(list))
        .route(&format!("{DOCUMENTS}/{{doc_id}}"), get(detail))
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
    let mut document = find(&mut tx, &access, &doc_id).await?;
    let sql = versions_sql("rendered_markdown", "ORDER BY version_no DESC LIMIT 1");
    document.latest_version = sqlx::query_as(&sql)
        .bind(&document.summary.id)
        .bind(&access.org_id)
        .fetch_optional(&mut *tx)
        .await?;
    Ok(Json(json!({ "document": document })))
}
