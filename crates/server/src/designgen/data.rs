//! What a job reads of the database beyond the design store.

use std::collections::BTreeMap;

use serde_json::Value;
use sqlx::{types::Json, PgPool};
use uuid::Uuid;

use crate::design::REVISION_EVENT;
use crate::{permissions::ProjectRole, store::tenant};

/// The role the person has in the project now; `None` if they see it no more.
pub(crate) async fn role(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    user: &str,
) -> sqlx::Result<Option<ProjectRole>> {
    let mut tx = tenant(pool, org).await?;
    let found: Option<(String, Option<String>)> = sqlx::query_as(
        r#"SELECT m."role", pm.role::text FROM "member" m
           LEFT JOIN project_members pm
             ON pm.project_id = $2 AND pm.org_id = m."organizationId" AND pm.user_id = m."userId"
           WHERE m."organizationId" = $1 AND m."userId" = $3"#,
    )
    .bind(org)
    .bind(project)
    .bind(user)
    .fetch_optional(&mut *tx)
    .await?;
    Ok(found.and_then(|(of_org, of_project)| {
        if of_org == "owner" || of_org == "admin" {
            Some(ProjectRole::Admin)
        } else {
            of_project.as_deref().and_then(ProjectRole::parse)
        }
    }))
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct Document {
    pub doc_id: String,
    pub kind: String,
    pub workflow_state: String,
    pub title: String,
}

pub(crate) async fn document(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    id: Uuid,
) -> sqlx::Result<Option<Document>> {
    let mut tx = tenant(pool, org).await?;
    sqlx::query_as(
        "SELECT doc_id, kind::text AS kind, workflow_state::text AS workflow_state, title \
         FROM documents WHERE id = $1 AND project_id = $2",
    )
    .bind(id)
    .bind(project)
    .fetch_optional(&mut *tx)
    .await
}

/// A revision as a job looks back at it.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct Revision {
    pub number: i32,
    pub origin: String,
    /// Whether it was made since the job first started.
    pub in_job: bool,
    /// `[{path, version, bytes}]`.
    pub files: Json<Vec<crate::design::FileMeta>>,
}

/// Newest first.
pub(crate) async fn revisions(
    pool: &PgPool,
    org: &str,
    design: Uuid,
    job: Uuid,
) -> sqlx::Result<Vec<Revision>> {
    let mut tx = tenant(pool, org).await?;
    sqlx::query_as(
        "SELECT r.number, r.origin::text AS origin, r.files, \
         r.created_at >= coalesce(j.started_at, j.created_at) AS in_job \
         FROM design_revisions r JOIN agent_jobs j ON j.id = $2 WHERE r.design_id = $1 ORDER BY r.number DESC",
    )
    .bind(design)
    .bind(job)
    .fetch_all(&mut *tx)
    .await
}

/// Saves what the screens share with the design, and gives back what it had.
pub(crate) async fn save_contract(
    pool: &PgPool,
    org: &str,
    design: Uuid,
    contract: &Value,
) -> sqlx::Result<Option<Value>> {
    let mut tx = tenant(pool, org).await?;
    let before: Option<Value> = sqlx::query_scalar(
        "UPDATE design_projects d SET contract = $2 \
         FROM (SELECT id, contract FROM design_projects WHERE id = $1 FOR UPDATE) old \
         WHERE d.id = old.id RETURNING old.contract",
    )
    .bind(design)
    .bind(contract)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(before)
}

pub(crate) async fn current_revision(pool: &PgPool, org: &str, design: Uuid) -> sqlx::Result<i32> {
    let mut tx = tenant(pool, org).await?;
    sqlx::query_scalar("SELECT revision FROM design_projects WHERE id = $1")
        .bind(design)
        .fetch_one(&mut *tx)
        .await
}

/// `(path, content)` of the design's files now.
pub(crate) async fn files(
    pool: &PgPool,
    org: &str,
    design: Uuid,
) -> sqlx::Result<BTreeMap<String, String>> {
    let mut tx = tenant(pool, org).await?;
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT path, content FROM design_files WHERE design_id = $1")
            .bind(design)
            .fetch_all(&mut *tx)
            .await?;
    Ok(rows.into_iter().collect())
}

/// The files as a revision had them.
pub(crate) async fn files_of(
    pool: &PgPool,
    org: &str,
    design: Uuid,
    revision: &Revision,
) -> sqlx::Result<BTreeMap<String, String>> {
    let mut tx = tenant(pool, org).await?;
    let mut found = BTreeMap::new();
    for file in &revision.files.0 {
        let content: String = sqlx::query_scalar(
            "SELECT content FROM design_file_versions WHERE design_id = $1 AND path = $2 AND version = $3",
        )
        .bind(design)
        .bind(&file.path)
        .bind(file.version)
        .fetch_one(&mut *tx)
        .await?;
        found.insert(file.path.clone(), content);
    }
    Ok(found)
}

/// The version of `path` that a job may write anew: it created it, and nobody else changed it since. A
/// screen that was there before is not the job's for having patched it, its menu among other things.
pub(crate) async fn own_version(
    pool: &PgPool,
    org: &str,
    design: Uuid,
    job: Uuid,
    path: &str,
) -> sqlx::Result<Option<i32>> {
    let mut tx = tenant(pool, org).await?;
    let history: Vec<(bool, Option<i32>)> = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM agent_job_events e WHERE e.job_id = $2 \
           AND e.data->>'type' = $4 AND (e.data->>'number')::int = r.number), \
         (SELECT (f->>'version')::int FROM jsonb_array_elements(r.files) f WHERE f->>'path' = $3) \
         FROM design_revisions r WHERE r.design_id = $1 ORDER BY r.number",
    )
    .bind(design)
    .bind(job)
    .bind(path)
    .bind(REVISION_EVENT)
    .fetch_all(&mut *tx)
    .await?;
    Ok(owned(&history))
}

/// Of the revisions in order, whether each is the job's and the version the file had in it.
fn owned(history: &[(bool, Option<i32>)]) -> Option<i32> {
    let (mut before, mut existed, mut created) = (None, false, false);
    for &(ours, version) in history {
        if version != before {
            if ours {
                created |= !existed;
            } else if created {
                return None;
            }
        }
        existed |= version.is_some();
        before = version;
    }
    before.filter(|_| created)
}

pub(crate) fn borrowed(files: &BTreeMap<String, String>) -> Vec<(&str, &str)> {
    files
        .iter()
        .map(|(path, content)| (path.as_str(), content.as_str()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::owned;

    #[test]
    fn a_job_owns_what_it_created_until_someone_else_changes_it() {
        assert_eq!(
            owned(&[(true, Some(1)), (true, Some(2)), (false, Some(2))]),
            Some(2)
        );
        // A person's edit is not the job's again because the job patched on top of it.
        assert_eq!(
            owned(&[(true, Some(1)), (false, Some(2)), (true, Some(3))]),
            None
        );
        // What was there before the job stays so: a patch of its menu, or even writing it again
        // after taking it out, creates nothing.
        assert_eq!(owned(&[(false, Some(1)), (true, Some(2))]), None);
        assert_eq!(
            owned(&[(false, Some(1)), (true, None), (true, Some(2))]),
            None
        );
        assert_eq!(owned(&[(false, Some(1))]), None);
    }
}
