//! A project's design systems (`design-system-repository.ts`): the one it has chosen, and the ones it
//! owns, as an append-only list of versions. Every write says which version it expects. The caller
//! validates and cleans the document first.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{types::Json, PgConnection, PgPool};
use uuid::Uuid;

use super::{DesignError, DesignErrorCode as Code};
use crate::store::tenant;

/// How many a project holds at most.
pub const MAX_PROJECT_DESIGN_SYSTEMS: i64 = 50;

/// A document already validated and cleaned, with what it is listed by.
#[derive(Debug, Clone)]
pub struct SystemDraft {
    pub document: Value,
    pub name: String,
    pub category: String,
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct System {
    pub id: Uuid,
    pub name: String,
    pub category: String,
    pub version: i32,
    pub approved_version: Option<i32>,
    pub origin: Value,
    pub updated_at: DateTime<Utc>,
}

const SELECT: &str = "SELECT s.id, s.name, s.category, s.version, s.origin, s.updated_at, \
    (SELECT max(v.version) FROM design_system_versions v WHERE v.system_id = s.id AND v.approved_by IS NOT NULL) AS approved_version \
    FROM design_systems s WHERE s.project_id = $1";

async fn record(conn: &mut PgConnection, project: Uuid, id: Uuid) -> sqlx::Result<Option<System>> {
    sqlx::query_as(&format!("{SELECT} AND s.id = $2"))
        .bind(project)
        .bind(id)
        .fetch_optional(conn)
        .await
}

async fn add_version(
    conn: &mut PgConnection,
    org: &str,
    project: Uuid,
    id: Uuid,
    version: i32,
    document: &Value,
    by: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO design_system_versions (system_id, version, org_id, project_id, document, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(version)
    .bind(org)
    .bind(project)
    .bind(Json(document))
    .bind(by)
    .execute(conn)
    .await?;
    Ok(())
}

/// Locks the system and checks the version the caller read is still its head; `false` if there is no
/// such system.
async fn lock_at(
    conn: &mut PgConnection,
    project: Uuid,
    id: Uuid,
    expected: i32,
) -> Result<bool, DesignError> {
    let head: Option<i32> = sqlx::query_scalar(
        "SELECT version FROM design_systems WHERE id = $1 AND project_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(project)
    .fetch_optional(conn)
    .await?;
    match head {
        Some(head) if head != expected => Err(DesignError::new(
            Code::VersionConflict,
            format!("the design system is at version {head}: read it again"),
        )),
        head => Ok(head.is_some()),
    }
}

/// # Errors
/// `edit_rejected` when the project is full, or the database fails.
pub async fn create(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    draft: &SystemDraft,
    origin: &Value,
    by: &str,
) -> Result<System, DesignError> {
    let mut tx = tenant(pool, org).await?;
    let held: i64 = sqlx::query_scalar("SELECT count(*) FROM design_systems WHERE project_id = $1")
        .bind(project)
        .fetch_one(&mut *tx)
        .await?;
    if held >= MAX_PROJECT_DESIGN_SYSTEMS {
        let max = MAX_PROJECT_DESIGN_SYSTEMS;
        let message = format!("a project holds at most {max} design systems");
        // A 409 of the routes.
        return Err(DesignError::new(Code::VersionConflict, message));
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO design_systems (org_id, project_id, name, category, origin, version, created_by) \
         VALUES ($1, $2, $3, $4, $5, 1, $6) RETURNING id",
    )
    .bind(org)
    .bind(project)
    .bind(&draft.name)
    .bind(&draft.category)
    .bind(Json(origin))
    .bind(by)
    .fetch_one(&mut *tx)
    .await?;
    add_version(&mut tx, org, project, id, 1, &draft.document, by).await?;
    let made = record(&mut tx, project, id)
        .await?
        .ok_or(sqlx::Error::RowNotFound)?;
    tx.commit().await?;
    Ok(made)
}

/// # Errors
/// If the database fails.
pub async fn find(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    id: Uuid,
) -> Result<Option<System>, DesignError> {
    let mut tx = tenant(pool, org).await?;
    Ok(record(&mut tx, project, id).await?)
}

/// # Errors
/// If the database fails.
pub async fn list(pool: &PgPool, org: &str, project: Uuid) -> Result<Vec<System>, DesignError> {
    let mut tx = tenant(pool, org).await?;
    Ok(sqlx::query_as(&format!("{SELECT} ORDER BY s.name, s.id"))
        .bind(project)
        .fetch_all(&mut *tx)
        .await?)
}

/// The document a version had.
///
/// # Errors
/// If the database fails.
pub async fn document(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    id: Uuid,
    version: i32,
) -> Result<Option<Value>, DesignError> {
    let mut tx = tenant(pool, org).await?;
    Ok(sqlx::query_scalar(
        "SELECT document FROM design_system_versions WHERE system_id = $1 AND project_id = $2 AND version = $3",
    )
    .bind(id)
    .bind(project)
    .bind(version)
    .fetch_optional(&mut *tx)
    .await?)
}

/// Writes the next version, as a draft. `None` if there is no such system.
///
/// # Errors
/// `version_conflict`, or the database fails.
pub async fn save(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    id: Uuid,
    expected_version: i32,
    draft: &SystemDraft,
    by: &str,
) -> Result<Option<System>, DesignError> {
    let mut tx = tenant(pool, org).await?;
    if !lock_at(&mut tx, project, id, expected_version).await? {
        return Ok(None);
    }
    let version = expected_version + 1;
    add_version(&mut tx, org, project, id, version, &draft.document, by).await?;
    sqlx::query(
        "UPDATE design_systems SET name = $1, category = $2, version = $3, updated_at = now() WHERE id = $4",
    )
    .bind(&draft.name)
    .bind(&draft.category)
    .bind(version)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let saved = record(&mut tx, project, id).await?;
    tx.commit().await?;
    Ok(saved)
}

/// Records who first approved the head, which must still be `version`.
///
/// # Errors
/// `version_conflict`, or the database fails.
pub async fn approve(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    id: Uuid,
    version: i32,
    by: &str,
) -> Result<Option<System>, DesignError> {
    let mut tx = tenant(pool, org).await?;
    if !lock_at(&mut tx, project, id, version).await? {
        return Ok(None);
    }
    sqlx::query(
        "UPDATE design_system_versions SET approved_by = $1, approved_at = now() \
         WHERE system_id = $2 AND version = $3 AND approved_by IS NULL",
    )
    .bind(by)
    .bind(id)
    .bind(version)
    .execute(&mut *tx)
    .await?;
    let approved = record(&mut tx, project, id).await?;
    tx.commit().await?;
    Ok(approved)
}

/// `None` while the project has not chosen one.
///
/// # Errors
/// If the database fails.
pub async fn active_id(
    pool: &PgPool,
    org: &str,
    project: Uuid,
) -> Result<Option<String>, DesignError> {
    let mut tx = tenant(pool, org).await?;
    Ok(
        sqlx::query_scalar("SELECT system_id FROM project_design_systems WHERE project_id = $1")
            .bind(project)
            .fetch_optional(&mut *tx)
            .await?,
    )
}

/// The caller checked who may, and that the system is there to be chosen.
///
/// # Errors
/// If the database fails.
pub async fn set_active(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    system: &str,
    by: &str,
) -> Result<(), DesignError> {
    let mut tx = tenant(pool, org).await?;
    sqlx::query(
        "INSERT INTO project_design_systems (project_id, org_id, system_id, updated_by) VALUES ($1, $2, $3, $4) \
         ON CONFLICT (project_id) DO UPDATE SET system_id = excluded.system_id, updated_by = excluded.updated_by, updated_at = now()",
    )
    .bind(project)
    .bind(org)
    .bind(system)
    .bind(by)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}
