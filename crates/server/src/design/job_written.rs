//! What a design job did, read back from the database: what it spent of its budget and what it left
//! written; and keeping or discarding what a cancelled one left (PRD-057, WO-1426). Discarding puts the
//! design back as it was before the job, only while nobody else changed it.

use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use super::{
    history, rows,
    write::{Writing, REVISION_EVENT},
    Author, DesignError, DesignStore, Origin,
};
use crate::{
    jobs::{append_event_in, Job},
    store::tenant,
};

const DECISION_EVENT: &str = "written";

/// What can be done with what a cancelled job wrote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum State {
    Nothing,
    Undecided,
    Kept,
    Discarded,
    /// Someone changed the design afterwards: discarding would take their work.
    KeepOnly,
}

impl State {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Nothing => "none",
            Self::Undecided => "undecided",
            Self::Kept => "kept",
            Self::Discarded => "discarded",
            Self::KeepOnly => "keep_only",
        }
    }
}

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
pub(super) struct Left {
    /// The revision before the job's first write, and the last one made while it ran.
    pub span: Option<(i32, i32)>,
    /// Whether any file is not as it was before the job.
    pub changed: bool,
    /// The screens it left written.
    pub screens: Vec<String>,
}

/// Its writes are the revisions noted on it as they were made: a person's restore, undo or write by
/// any other way meanwhile is not among them.
pub(super) async fn left(pool: &PgPool, org: &str, job: &Job) -> sqlx::Result<Left> {
    let mut tx = tenant(pool, org).await?;
    let (first, last): (Option<i32>, Option<i32>) = sqlx::query_as(
        "SELECT min((data->>'number')::int), max((data->>'number')::int) \
         FROM agent_job_events WHERE job_id = $1 AND data->>'type' = $2",
    )
    .bind(job.id)
    .bind(REVISION_EVENT)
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

/// Whether the design had no revision before the job.
pub(super) async fn design_is_new(pool: &PgPool, org: &str, job: &Job) -> sqlx::Result<bool> {
    let mut tx = tenant(pool, org).await?;
    sqlx::query_scalar(
        "SELECT NOT EXISTS (SELECT 1 FROM design_revisions WHERE design_id = $1 AND created_at < $2)",
    )
    .bind(job.design_id)
    .bind(job.started_at.unwrap_or(job.created_at))
    .fetch_one(&mut *tx)
    .await
}

/// Every revision since the job's first write is its own, nothing was locked since it started, and no
/// other job is on the design.
async fn discardable(pool: &PgPool, org: &str, job: &Job, base: i32) -> sqlx::Result<bool> {
    let mut tx = tenant(pool, org).await?;
    sqlx::query_scalar(
        "SELECT NOT EXISTS (SELECT 1 FROM design_revisions r WHERE r.design_id = $1 AND r.number > $2 \
           AND NOT EXISTS (SELECT 1 FROM agent_job_events e WHERE e.job_id = $4 \
             AND e.data->>'type' = $5 AND (e.data->>'number')::int = r.number)) \
         AND NOT EXISTS (SELECT 1 FROM design_element_locks WHERE design_id = $1 AND locked_at >= $3) \
         AND NOT EXISTS (SELECT 1 FROM agent_jobs WHERE design_id = $1 AND kind = 'design' \
           AND status IN ('queued', 'running'))",
    )
    .bind(job.design_id)
    .bind(base)
    .bind(job.started_at)
    .bind(job.id)
    .bind(REVISION_EVENT)
    .fetch_one(&mut *tx)
    .await
}

/// The state of what a cancelled job wrote, and what it left.
pub(super) async fn state(pool: &PgPool, org: &str, job: &Job) -> sqlx::Result<(State, Left)> {
    let mut tx = tenant(pool, org).await?;
    // A discard wins over a keep: the files are gone.
    let decided: Option<String> = sqlx::query_scalar(
        "SELECT data->>'action' FROM agent_job_events WHERE job_id = $1 AND data->>'type' = $2 \
         ORDER BY data->>'action' LIMIT 1",
    )
    .bind(job.id)
    .bind(DECISION_EVENT)
    .fetch_optional(&mut *tx)
    .await?;
    drop(tx);
    let mut left = left(pool, org, job).await?;
    let state = match (decided.as_deref(), left.span) {
        (Some("discard"), _) => {
            left.screens.clear();
            State::Discarded
        }
        (Some(_), _) => State::Kept,
        (None, Some(span)) if left.changed => {
            if discardable(pool, org, job, span.0).await? {
                State::Undecided
            } else {
                State::KeepOnly
            }
        }
        (None, _) => State::Nothing,
    };
    Ok((state, left))
}

/// Why a decision was not taken.
#[derive(Debug)]
pub(super) enum Refusal {
    Conflict,
    Failed(DesignError),
}

impl<E: Into<DesignError>> From<E> for Refusal {
    fn from(error: E) -> Self {
        Self::Failed(error.into())
    }
}

impl DesignStore {
    /// Keeps or discards what a cancelled job wrote. The design's row is held from the look at its state
    /// to the commit, and the files, what its screens share and the decision are written together or not
    /// at all. A new design is emptied.
    pub(super) async fn decide(
        &self,
        pool: &PgPool,
        job: &Job,
        discard: bool,
        user: &str,
    ) -> Result<(), Refusal> {
        let mut writing = self.writing(job.design_id).await?;
        let (state, left) = state(pool, &self.org_id, job).await?;
        let (action, base) = match (discard, state, left.span) {
            (false, State::Kept, _) | (true, State::Discarded, _) => return Ok(()),
            (false, State::Undecided | State::KeepOnly, _) => ("keep", None),
            (true, State::Undecided, Some((base, _))) => ("discard", Some(base)),
            _ => return Err(Refusal::Conflict),
        };
        if let Some(base) = base {
            put_back_before(&mut writing, job, base, user).await?;
        }
        let data = json!({ "type": DECISION_EVENT, "action": action });
        append_event_in(&mut writing.tx, &self.org_id, job.id, &data).await?;
        self.keep(writing).await?;
        Ok(())
    }
}

/// The files of revision `base`, none for a new design, and what its screens shared then.
async fn put_back_before(
    writing: &mut Writing<'_>,
    job: &Job,
    base: i32,
    user: &str,
) -> Result<(), DesignError> {
    let design = job.design_id;
    let summary = if base == 0 {
        for file in rows::list_files(&mut writing.tx, design).await? {
            rows::delete_file(&mut writing.tx, design, &file.path).await?;
        }
        "cancelled job discarded".to_owned()
    } else {
        let target = rows::find_revision(&mut writing.tx, design, base)
            .await?
            .ok_or(sqlx::Error::RowNotFound)?;
        history::put_back(writing, &target, user).await?;
        format!("restored revision {base}")
    };
    writing
        .revise(&Author::new(user, Origin::Restore, &summary))
        .await?;
    // What the job found when it first changed the contract; a new design had none.
    let before: Option<Value> = sqlx::query_scalar(
        "SELECT data->'contract' FROM agent_job_events WHERE job_id = $1 \
         AND data->>'type' = 'contract_before' ORDER BY seq LIMIT 1",
    )
    .bind(job.id)
    .fetch_optional(&mut *writing.tx)
    .await?;
    if base == 0 || before.is_some() {
        let before = before.filter(|contract| base != 0 && !contract.is_null());
        sqlx::query("UPDATE design_projects SET contract = $2 WHERE id = $1")
            .bind(design)
            .bind(before)
            .execute(&mut *writing.tx)
            .await?;
    }
    Ok(())
}
