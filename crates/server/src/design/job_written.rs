//! What a design job did, read back from the database: what it spent of its budget and what it left
//! written.

use sqlx::PgPool;
use uuid::Uuid;

use crate::{jobs::Job, store::tenant};

/// `(used, budget)` in tokens; `None` before the job says its budget.
pub(super) async fn usage(pool: &PgPool, org: &str, job: Uuid) -> sqlx::Result<Option<(i64, i64)>> {
    let mut tx = tenant(pool, org).await?;
    let (used, budget): (i64, Option<i64>) = sqlx::query_as(
        "SELECT coalesce(sum((data->>'totalTokens')::bigint) FILTER (WHERE data->>'type' = 'usage'), 0)::bigint, \
         (SELECT (data->>'budget')::bigint FROM agent_job_events \
          WHERE job_id = $1 AND data->>'type' = 'job_budget' ORDER BY seq DESC LIMIT 1) \
         FROM agent_job_events WHERE job_id = $1",
    )
    .bind(job)
    .fetch_one(&mut *tx)
    .await?;
    Ok(budget.map(|budget| (used, budget)))
}

/// What the job's writes left, over all its attempts.
#[derive(Debug, Default)]
#[allow(dead_code)] // `span` and `changed` say whether it can be discarded (WO-1426)
pub(super) struct Left {
    /// The revision before the job's first write, and the last one made while it ran.
    pub span: Option<(i32, i32)>,
    /// Whether any file is not as it was before the job.
    pub changed: bool,
    /// The screens it left written.
    pub screens: Vec<String>,
}

/// A job that never started wrote nothing. Its writes are the designer's revisions, asked by the same
/// person, made while it ran.
pub(super) async fn left(pool: &PgPool, org: &str, job: &Job) -> sqlx::Result<Left> {
    let Some(started) = job.started_at else {
        return Ok(Left::default());
    };
    let mut tx = tenant(pool, org).await?;
    let (first, last): (Option<i32>, Option<i32>) = sqlx::query_as(
        "SELECT min(number) FILTER (WHERE origin::text = 'agent' AND created_by = $4), max(number) \
         FROM design_revisions WHERE design_id = $1 AND created_at >= $2 \
         AND created_at <= coalesce($3, now())",
    )
    .bind(job.design_id)
    .bind(started)
    .bind(job.finished_at)
    .bind(&job.requested_by)
    .fetch_one(&mut *tx)
    .await?;
    let (Some(first), Some(last)) = (first, last) else {
        return Ok(Left::default());
    };
    let span = (first - 1, last);
    // The files that differ between the two revisions, and whether they are still there.
    let differing: Vec<(String, bool)> = sqlx::query_as(
        "WITH held AS ( \
           SELECT r.number, f->>'path' AS path, v.content FROM design_revisions r \
           CROSS JOIN LATERAL jsonb_array_elements(r.files) f \
           JOIN design_file_versions v ON v.design_id = r.design_id AND v.path = f->>'path' \
             AND v.version = (f->>'version')::int \
           WHERE r.design_id = $1 AND r.number IN ($2, $3)) \
         SELECT coalesce(a.path, b.path), b.path IS NOT NULL \
         FROM (SELECT * FROM held WHERE number = $2) a \
         FULL JOIN (SELECT * FROM held WHERE number = $3) b ON a.path = b.path \
         WHERE a.content IS DISTINCT FROM b.content ORDER BY 1",
    )
    .bind(job.design_id)
    .bind(span.0)
    .bind(span.1)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Left {
        span: Some(span),
        changed: !differing.is_empty(),
        screens: differing
            .into_iter()
            .filter(|(path, there)| {
                *there && path.rsplit_once('.').is_some_and(|(_, e)| e == "html")
            })
            .map(|(path, _)| path)
            .collect(),
    })
}
