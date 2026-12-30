//! `documents` and `document_versions` (`documents-repository.ts` and the writes of
//! `pg-project-engine.ts`).

use chrono::{DateTime, Utc};
use serde_json::{Map, Value};
use sqlx::{types::Json, PgConnection};
use uuid::Uuid;

/// A row of `documents`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Document {
    pub id: Uuid,
    pub doc_id: String,
    pub kind: String,
    pub title: String,
    pub source_path: String,
    /// `collab`, `generated` or `import`.
    pub origin: String,
    /// `draft`, `in_review`, `published` or `archived`.
    pub workflow_state: String,
    pub published_version_id: Option<Uuid>,
    pub published_raw: Option<String>,
    pub published_content_hash: Option<String>,
    pub pending_editable_patch: Option<Json<Map<String, Value>>>,
    pub created_by: Option<String>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Version {
    pub id: Uuid,
    pub version_no: i32,
    pub reason: String,
    pub rendered_markdown: String,
    pub frontmatter: Json<Map<String, Value>>,
    pub content_hash: String,
    pub contributors: Vec<String>,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Copy)]
pub struct NewDocument<'a> {
    pub project: Uuid,
    pub doc_id: &'a str,
    pub kind: &'a str,
    pub title: &'a str,
    pub source_path: &'a str,
    pub origin: &'a str,
    pub workflow_state: &'a str,
    /// The content and its hash, for a document that is born published.
    pub published: Option<(&'a str, &'a str)>,
    pub created_by: Option<&'a str>,
}

#[derive(Debug, Clone, Copy)]
pub struct NewVersion<'a> {
    pub document: Uuid,
    pub reason: &'a str,
    pub rendered_markdown: &'a str,
    pub frontmatter: &'a Map<String, Value>,
    pub content_hash: &'a str,
    pub contributors: &'a [String],
    pub created_by: Option<&'a str>,
}

const SELECT: &str = "SELECT id, doc_id, kind::text AS kind, title, source_path, \
    origin::text AS origin, workflow_state::text AS workflow_state, published_version_id, \
    published_raw, published_content_hash, pending_editable_patch, created_by, updated_at \
    FROM documents WHERE project_id = $1";

/// Every document of the project, in any state, by path: the drift report lists its issues in this order.
///
/// # Errors
/// If the database fails.
pub async fn list(conn: &mut PgConnection, project: Uuid) -> Result<Vec<Document>, sqlx::Error> {
    sqlx::query_as(&format!("{SELECT} ORDER BY source_path"))
        .bind(project)
        .fetch_all(conn)
        .await
}

/// # Errors
/// If the database fails.
pub async fn find(
    conn: &mut PgConnection,
    project: Uuid,
    doc_id: &str,
) -> Result<Option<Document>, sqlx::Error> {
    sqlx::query_as(&format!("{SELECT} AND doc_id = $2"))
        .bind(project)
        .bind(doc_id)
        .fetch_optional(conn)
        .await
}

/// The version with the highest number.
///
/// # Errors
/// If the database fails.
pub async fn latest_version(
    conn: &mut PgConnection,
    document: Uuid,
) -> Result<Option<Version>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, version_no, reason::text AS reason, rendered_markdown, frontmatter, \
         content_hash, contributors, created_by, created_at FROM document_versions \
         WHERE document_id = $1 ORDER BY version_no DESC LIMIT 1",
    )
    .bind(document)
    .fetch_optional(conn)
    .await
}

/// # Errors
/// If the database fails: the id is taken, or the project is not of this organization.
pub async fn insert(conn: &mut PgConnection, new: NewDocument<'_>) -> Result<Uuid, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, \
         workflow_state, published_raw, published_content_hash, created_by) \
         VALUES (NULLIF(current_setting('app.org_id', true), ''), $1, $2, $3::document_kind, $4, \
         $5, $6::document_origin, $7::document_workflow_state, $8, $9, $10) RETURNING id",
    )
    .bind(new.project)
    .bind(new.doc_id)
    .bind(new.kind)
    .bind(new.title)
    .bind(new.source_path)
    .bind(new.origin)
    .bind(new.workflow_state)
    .bind(new.published.map(|(raw, _)| raw))
    .bind(new.published.map(|(_, hash)| hash))
    .bind(new.created_by)
    .fetch_one(conn)
    .await
}

/// Freezes the next version of a document and returns its id and number. The callers hold the lock of
/// the project; without it, two of them collide on the unique number instead of overwriting.
///
/// # Errors
/// If the database fails.
pub async fn add_version(
    conn: &mut PgConnection,
    new: NewVersion<'_>,
) -> Result<(Uuid, i32), sqlx::Error> {
    sqlx::query_as(
        "INSERT INTO document_versions (org_id, document_id, version_no, reason, \
         rendered_markdown, frontmatter, content_hash, contributors, created_by) \
         SELECT NULLIF(current_setting('app.org_id', true), ''), $1, \
         coalesce(max(version_no), 0) + 1, $2::document_version_reason, $3, $4, $5, $6, $7 \
         FROM document_versions WHERE document_id = $1 RETURNING id, version_no",
    )
    .bind(new.document)
    .bind(new.reason)
    .bind(new.rendered_markdown)
    .bind(Json(new.frontmatter))
    .bind(new.content_hash)
    .bind(new.contributors)
    .bind(new.created_by)
    .fetch_one(conn)
    .await
}

/// Makes `version` the content of the document; its state stays.
///
/// # Errors
/// If the database fails.
pub async fn set_content(
    conn: &mut PgConnection,
    document: Uuid,
    raw: &str,
    content_hash: &str,
    version: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE documents SET published_raw = $2, \
         published_content_hash = $3, published_version_id = $4, \
         updated_at = date_trunc('milliseconds', clock_timestamp()) WHERE id = $1",
    )
    .bind(document)
    .bind(raw)
    .bind(content_hash)
    .bind(version)
    .execute(conn)
    .await?;
    Ok(())
}

/// Merges `fields` into what the live editor applies when it next opens the document.
///
/// # Errors
/// If the database fails.
pub async fn queue_patch(
    conn: &mut PgConnection,
    document: Uuid,
    fields: &Map<String, Value>,
) -> Result<(), sqlx::Error> {
    crate::collab::store::lock_owner(conn).await?;
    sqlx::query(
        "UPDATE documents SET pending_editable_patch = \
         coalesce(pending_editable_patch, '{}'::jsonb) || $2, \
         updated_at = date_trunc('milliseconds', clock_timestamp()) WHERE id = $1",
    )
    .bind(document)
    .bind(Json(fields))
    .execute(conn)
    .await?;
    Ok(())
}

/// Moves a document from one state to another; `false` when it was not in `from`.
///
/// # Errors
/// If the database fails.
pub async fn transition(
    conn: &mut PgConnection,
    project: Uuid,
    doc_id: &str,
    from: &str,
    to: &str,
) -> Result<bool, sqlx::Error> {
    let changed = sqlx::query(
        "UPDATE documents SET workflow_state = $4::document_workflow_state, \
         updated_at = date_trunc('milliseconds', clock_timestamp()) \
         WHERE project_id = $1 AND doc_id = $2 AND workflow_state = $3::document_workflow_state",
    )
    .bind(project)
    .bind(doc_id)
    .bind(from)
    .bind(to)
    .execute(conn)
    .await?;
    Ok(changed.rows_affected() == 1)
}
