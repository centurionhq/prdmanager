//! The queries over one design, on the transaction that holds its row (`design-repository.ts`).

use sqlx::{types::Json, PgConnection, Row};
use uuid::Uuid;

/// The row of a design, as far as a write cares.
#[derive(Debug, Clone)]
pub(crate) struct Design {
    pub id: Uuid,
    pub org_id: String,
    pub revision: i32,
    pub conversation_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct FileMeta {
    pub path: String,
    pub version: i32,
    pub bytes: i32,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct DesignFile {
    pub path: String,
    pub version: i32,
    pub bytes: i32,
    pub content: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct Revision {
    pub number: i32,
    pub files: Json<Vec<FileMeta>>,
    pub restored_from: Option<i32>,
    pub redo_to: Option<i32>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Lock {
    pub path: String,
    pub element_id: String,
    pub locked_by: String,
}

pub(crate) struct NewRevision<'a> {
    pub origin: &'a str,
    pub summary: &'a str,
    pub created_by: &'a str,
    pub restored_from: Option<i32>,
    pub redo_to: Option<i32>,
    pub history_step: Option<&'a str>,
}

/// Holds the row until the transaction ends: Node's writes of the design wait for it, and this for
/// them.
pub(crate) async fn lock_design(conn: &mut PgConnection, id: Uuid) -> sqlx::Result<Option<Design>> {
    let row = sqlx::query(
        "SELECT org_id, revision, conversation_id FROM design_projects WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(conn)
    .await?;
    row.map(|row| {
        Ok(Design {
            id,
            org_id: row.try_get("org_id")?,
            revision: row.try_get("revision")?,
            conversation_id: row.try_get("conversation_id")?,
        })
    })
    .transpose()
}

pub(crate) async fn conversation_owner(
    conn: &mut PgConnection,
    conversation: Uuid,
) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar("SELECT owner_id FROM agent_conversations WHERE id = $1")
        .bind(conversation)
        .fetch_optional(conn)
        .await
}

pub(crate) async fn list_files(
    conn: &mut PgConnection,
    design: Uuid,
) -> sqlx::Result<Vec<FileMeta>> {
    let rows = sqlx::query(
        r#"SELECT path, version, bytes FROM design_files WHERE design_id = $1 ORDER BY path COLLATE "C""#,
    )
    .bind(design)
    .fetch_all(conn)
    .await?;
    rows.into_iter()
        .map(|row| {
            Ok(FileMeta {
                path: row.try_get("path")?,
                version: row.try_get("version")?,
                bytes: row.try_get("bytes")?,
            })
        })
        .collect()
}

pub(crate) async fn read_file(
    conn: &mut PgConnection,
    design: Uuid,
    path: &str,
) -> sqlx::Result<Option<DesignFile>> {
    sqlx::query_as(
        "SELECT path, version, bytes, content FROM design_files WHERE design_id = $1 AND path = $2",
    )
    .bind(design)
    .bind(path)
    .fetch_optional(conn)
    .await
}

pub(crate) async fn read_version(
    conn: &mut PgConnection,
    design: Uuid,
    path: &str,
    version: i32,
) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "SELECT content FROM design_file_versions WHERE design_id = $1 AND path = $2 AND version = $3",
    )
    .bind(design)
    .bind(path)
    .bind(version)
    .fetch_optional(conn)
    .await
}

/// What every version of every file of the design adds up to, the deleted ones too.
pub(crate) async fn version_bytes(conn: &mut PgConnection, design: Uuid) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "SELECT coalesce(sum(bytes), 0)::bigint FROM design_file_versions WHERE design_id = $1",
    )
    .bind(design)
    .fetch_one(conn)
    .await
}

/// Creates or replaces a file under a version it has never had, even if it was deleted before.
pub(crate) async fn put_file(
    conn: &mut PgConnection,
    design: &Design,
    path: &str,
    content: &str,
    created_by: &str,
) -> sqlx::Result<FileMeta> {
    let last: Option<i32> = sqlx::query_scalar(
        "SELECT max(version) FROM design_file_versions WHERE design_id = $1 AND path = $2",
    )
    .bind(design.id)
    .bind(path)
    .fetch_one(&mut *conn)
    .await?;
    let file = FileMeta {
        path: path.into(),
        version: last.unwrap_or(0) + 1,
        bytes: i32::try_from(content.len()).unwrap_or(i32::MAX),
    };
    sqlx::query(
        "INSERT INTO design_file_versions (org_id, design_id, path, version, content, bytes, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(&design.org_id)
    .bind(design.id)
    .bind(path)
    .bind(file.version)
    .bind(content)
    .bind(file.bytes)
    .bind(created_by)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "INSERT INTO design_files (org_id, design_id, path, version, content, bytes) VALUES ($1, $2, $3, $4, $5, $6) \
         ON CONFLICT (design_id, path) DO UPDATE SET content = excluded.content, version = excluded.version, \
         bytes = excluded.bytes, updated_at = now()",
    )
    .bind(&design.org_id)
    .bind(design.id)
    .bind(path)
    .bind(file.version)
    .bind(content)
    .bind(file.bytes)
    .execute(&mut *conn)
    .await?;
    sqlx::query("UPDATE design_projects SET updated_at = now() WHERE id = $1")
        .bind(design.id)
        .execute(conn)
        .await?;
    Ok(file)
}

pub(crate) async fn delete_file(
    conn: &mut PgConnection,
    design: Uuid,
    path: &str,
) -> sqlx::Result<()> {
    sqlx::query("DELETE FROM design_files WHERE design_id = $1 AND path = $2")
        .bind(design)
        .bind(path)
        .execute(conn)
        .await?;
    Ok(())
}

pub(crate) async fn find_revision(
    conn: &mut PgConnection,
    design: Uuid,
    number: i32,
) -> sqlx::Result<Option<Revision>> {
    sqlx::query_as(
        "SELECT number, files, restored_from, redo_to FROM design_revisions WHERE design_id = $1 AND number = $2",
    )
    .bind(design)
    .bind(number)
    .fetch_optional(conn)
    .await
}

/// Records the files as they are now and advances the design to that revision.
pub(crate) async fn add_revision(
    conn: &mut PgConnection,
    design: &Design,
    revision: NewRevision<'_>,
) -> sqlx::Result<i32> {
    let number: i32 = sqlx::query_scalar(
        "UPDATE design_projects SET revision = revision + 1, updated_at = now() WHERE id = $1 RETURNING revision",
    )
    .bind(design.id)
    .fetch_one(&mut *conn)
    .await?;
    let files = Json(list_files(conn, design.id).await?);
    sqlx::query(
        "INSERT INTO design_revisions (org_id, design_id, number, files, origin, summary, created_by, restored_from, redo_to, history_step) \
         VALUES ($1, $2, $3, $4, $5::design_revision_origin, $6, $7, $8, $9, $10::design_history_step)",
    )
    .bind(&design.org_id)
    .bind(design.id)
    .bind(number)
    .bind(files)
    .bind(revision.origin)
    .bind(revision.summary)
    .bind(revision.created_by)
    .bind(revision.restored_from)
    .bind(revision.redo_to)
    .bind(revision.history_step)
    .execute(conn)
    .await?;
    Ok(number)
}

pub(crate) async fn list_locks(conn: &mut PgConnection, design: Uuid) -> sqlx::Result<Vec<Lock>> {
    sqlx::query_as(
        "SELECT path, element_id, locked_by FROM design_element_locks WHERE design_id = $1 ORDER BY locked_at, id",
    )
    .bind(design)
    .fetch_all(conn)
    .await
}
