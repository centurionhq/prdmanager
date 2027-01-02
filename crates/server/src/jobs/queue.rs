//! The job queue (`jobs-repository.ts`): one table and two functions of the migrations, shared with
//! Node, with the same advisory lock over creation.

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{types::Json, PgConnection, PgPool, Postgres, Transaction};
use uuid::Uuid;

use super::Lane;
use crate::{
    design::NewDesign,
    quotas::{self, Breakdown},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobKind {
    Design,
    Export,
}

impl JobKind {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Design => "design",
            Self::Export => "export",
        }
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Job {
    pub id: Uuid,
    pub org_id: String,
    pub design_id: Uuid,
    /// `queued`, `running`, `succeeded`, `failed` or `cancelled`.
    pub status: String,
    pub kind: String,
    pub request: Value,
    pub attempt: i32,
    pub max_attempts: i32,
    pub error_code: Option<String>,
    pub cancel_requested: bool,
    pub requested_by: String,
    pub created_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
}

macro_rules! columns {
    () => {
        "id, org_id, design_id, status::text AS status, kind, request, attempt, max_attempts, \
         error_code, cancel_requested, requested_by, created_at, started_at, finished_at"
    };
}

#[derive(Debug, Clone)]
pub struct NewJob {
    pub design_id: Uuid,
    pub request: Value,
    pub requested_by: String,
    pub max_attempts: i32,
    pub kind: JobKind,
}

impl NewJob {
    /// A design job with three attempts.
    #[must_use]
    pub fn new(design_id: Uuid, request: Value, requested_by: &str) -> Self {
        Self {
            design_id,
            request,
            requested_by: requested_by.into(),
            max_attempts: 3,
            kind: JobKind::Design,
        }
    }
}

/// What an organization may create.
#[derive(Debug, Clone)]
pub struct Limit<'a> {
    /// Jobs created since then count against `max`; the daily limit starts at midnight UTC.
    pub since: DateTime<Utc>,
    pub max: i64,
    /// Refuses when that many of the organization's jobs are waiting.
    pub max_queued: Option<i64>,
    /// Refuses a second active job for the same design.
    pub one_active_per_design: bool,
    /// Counts only the jobs whose request asks for this format.
    pub request_format: Option<&'a str>,
    /// Leaves those out of the same counts.
    pub except_format: Option<&'a str>,
}

/// How a run of a job can end; `Queued` puts it back in line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Status {
    Succeeded,
    Cancelled,
    Queued,
    Failed(String),
}

#[derive(Debug)]
pub enum JobsError {
    /// The design already has a job queued or running.
    DesignBusy,
    /// The organization already has as many jobs waiting as it may.
    QueueFull,
    Database(sqlx::Error),
}

impl std::fmt::Display for JobsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DesignBusy => f.write_str("this design already has a job queued or running"),
            Self::QueueFull => f.write_str("the organization has too many jobs waiting"),
            Self::Database(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for JobsError {}

impl From<sqlx::Error> for JobsError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub struct Claim {
    pub job_id: Uuid,
    pub org_id: String,
}

/// The next job of the lane, under a lease. The queue is one for every organization.
///
/// # Errors
/// If the database fails.
pub async fn claim(
    pool: &PgPool,
    owner: &str,
    lease_seconds: i32,
    concurrency: i32,
    lane: Lane,
) -> sqlx::Result<Option<Claim>> {
    sqlx::query_as("SELECT job_id, org_id FROM claim_agent_job($1, $2, $3, $4)")
        .bind(owner)
        .bind(lease_seconds)
        .bind(concurrency)
        .bind(lane.as_str())
        .fetch_optional(pool)
        .await
}

/// Where a queued job stands, 1 being next; `None` when it is not waiting.
///
/// # Errors
/// If the database fails.
pub async fn queue_position(pool: &PgPool, job: Uuid) -> sqlx::Result<Option<i32>> {
    let position: Option<i32> = sqlx::query_scalar("SELECT agent_job_queue_position($1)")
        .bind(job)
        .fetch_one(pool)
        .await?;
    Ok(position.filter(|position| *position != 0))
}

async fn count_created(
    conn: &mut PgConnection,
    kind: JobKind,
    limit: &Limit<'_>,
) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "SELECT count(*) FROM agent_jobs WHERE kind = $1 AND created_at >= $2 \
         AND ($3::text IS NULL OR request->>'format' = $3) AND ($4::text IS NULL OR request->>'format' IS DISTINCT FROM $4)",
    )
    .bind(kind.as_str())
    .bind(limit.since)
    .bind(limit.request_format)
    .bind(limit.except_format)
    .fetch_one(conn)
    .await
}

async fn count_waiting(
    conn: &mut PgConnection,
    kind: JobKind,
    limit: &Limit<'_>,
) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "SELECT count(*) FROM agent_jobs WHERE kind = $1 AND status = 'queued' \
         AND ($2::text IS NULL OR request->>'format' = $2) AND ($3::text IS NULL OR request->>'format' IS DISTINCT FROM $3)",
    )
    .bind(kind.as_str())
    .bind(limit.request_format)
    .bind(limit.except_format)
    .fetch_one(conn)
    .await
}

/// Whether `adding` more jobs fit among those waiting.
async fn has_room(
    conn: &mut PgConnection,
    kind: JobKind,
    limit: &Limit<'_>,
    adding: usize,
) -> Result<(), JobsError> {
    let Some(max) = limit.max_queued else {
        return Ok(());
    };
    let adding = i64::try_from(adding).unwrap_or(i64::MAX);
    if count_waiting(conn, kind, limit)
        .await?
        .saturating_add(adding)
        > max
    {
        return Err(JobsError::QueueFull);
    }
    Ok(())
}

async fn insert(conn: &mut PgConnection, org: &str, job: &NewJob) -> sqlx::Result<Job> {
    sqlx::query_as(concat!(
        "INSERT INTO agent_jobs (org_id, design_id, request, requested_by, max_attempts, kind, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp()) RETURNING ",
        columns!()
    ))
    .bind(org)
    .bind(job.design_id)
    .bind(Json(&job.request))
    .bind(&job.requested_by)
    .bind(job.max_attempts)
    .bind(job.kind.as_str())
    .fetch_one(conn)
    .await
}

/// [`Queue::append_event`] within a transaction of the organization.
pub(crate) async fn append_event_in(
    conn: &mut PgConnection,
    org: &str,
    job: Uuid,
    data: &Value,
) -> sqlx::Result<i32> {
    // The job's row orders its writers, so `seq` has no gaps and no repeats.
    sqlx::query("SELECT id FROM agent_jobs WHERE id = $1 FOR UPDATE")
        .bind(job)
        .execute(&mut *conn)
        .await?;
    sqlx::query_scalar(
        "INSERT INTO agent_job_events (org_id, job_id, seq, data) \
         SELECT $1, $2, coalesce(max(seq), 0) + 1, $3 FROM agent_job_events WHERE job_id = $2 RETURNING seq",
    )
    .bind(org)
    .bind(job)
    .bind(Json(data))
    .fetch_one(conn)
    .await
}

/// The jobs of one organization.
#[derive(Clone)]
pub struct Queue {
    pool: PgPool,
    org_id: String,
}

impl Queue {
    #[must_use]
    pub fn new(pool: PgPool, org_id: &str) -> Self {
        Self {
            pool,
            org_id: org_id.into(),
        }
    }

    async fn tenant(&self) -> sqlx::Result<Transaction<'static, Postgres>> {
        crate::store::tenant(&self.pool, &self.org_id).await
    }

    /// One creation at a time per organization, so two cannot both pass the same check.
    async fn creating(&self) -> sqlx::Result<Transaction<'static, Postgres>> {
        let mut tx = self.tenant().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(format!("prdm:agent-jobs:{}", self.org_id))
            .execute(&mut *tx)
            .await?;
        Ok(tx)
    }

    /// Gives back what the job still holds of the day's quota.
    pub(super) async fn release_quota(&self, job: Uuid) -> sqlx::Result<()> {
        let none = Breakdown::default();
        quotas::settle_job(&self.pool, &self.org_id, job, None, None, none).await
    }

    /// Gives back what jobs that ended without settling still hold of today's quota.
    pub(super) async fn release_ended(&self) -> sqlx::Result<()> {
        quotas::settle_ended(&self.pool, &self.org_id, quotas::today()).await
    }

    /// `None` when the organization has already created `limit.max` jobs since `limit.since`.
    ///
    /// # Errors
    /// [`JobsError`].
    pub async fn create(&self, job: &NewJob, limit: &Limit<'_>) -> Result<Option<Job>, JobsError> {
        let mut tx = self.creating().await?;
        if limit.one_active_per_design {
            let busy: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM agent_jobs WHERE design_id = $1 AND kind = $2 AND status IN ('queued', 'running'))",
            )
            .bind(job.design_id)
            .bind(job.kind.as_str())
            .fetch_one(&mut *tx)
            .await?;
            if busy {
                return Err(JobsError::DesignBusy);
            }
        }
        if count_created(&mut tx, job.kind, limit).await? >= limit.max {
            return Ok(None);
        }
        has_room(&mut tx, job.kind, limit, 1).await?;
        let made = insert(&mut tx, &self.org_id, job).await?;
        tx.commit().await?;
        Ok(Some(made))
    }

    /// A new design and its first job, both or neither; `None` when the limit is used up.
    ///
    /// # Errors
    /// [`JobsError`].
    pub async fn create_with_new_design(
        &self,
        design: &NewDesign<'_>,
        request: &Value,
        requested_by: &str,
        limit: &Limit<'_>,
    ) -> Result<Option<Job>, JobsError> {
        let wanted = [(design.clone(), request.clone())];
        let mut made = self
            .create_with_new_designs(&wanted, requested_by, limit)
            .await?;
        Ok(made.pop())
    }

    /// Several designs, each with its first job, in the order given and all in one go. What is left of
    /// `limit.max` may allow only the first of them, or none. All of those have to fit in the queue.
    ///
    /// # Errors
    /// [`JobsError`].
    pub async fn create_with_new_designs(
        &self,
        wanted: &[(NewDesign<'_>, Value)],
        requested_by: &str,
        limit: &Limit<'_>,
    ) -> Result<Vec<Job>, JobsError> {
        let mut tx = self.creating().await?;
        let created = count_created(&mut tx, JobKind::Design, limit).await?;
        let left = usize::try_from(limit.max.saturating_sub(created)).unwrap_or(0);
        let wanted = &wanted[..wanted.len().min(left)];
        if wanted.is_empty() {
            return Ok(Vec::new());
        }
        has_room(&mut tx, JobKind::Design, limit, wanted.len()).await?;
        let mut made = Vec::with_capacity(wanted.len());
        for (design, request) in wanted {
            let id = design.insert(&mut tx, &self.org_id).await?;
            let job = NewJob::new(id, request.clone(), requested_by);
            let inserted = insert(&mut tx, &self.org_id, &job).await?;
            made.push(inserted);
        }
        tx.commit().await?;
        Ok(made)
    }

    /// How many design jobs are waiting, and how many were created since `limit.since`.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn standing(&self, limit: &Limit<'_>) -> sqlx::Result<(i64, i64)> {
        let mut tx = self.tenant().await?;
        let waiting = count_waiting(&mut tx, JobKind::Design, limit).await?;
        let created = count_created(&mut tx, JobKind::Design, limit).await?;
        Ok((waiting, created))
    }

    /// # Errors
    /// If the database fails.
    pub async fn find(&self, id: Uuid) -> sqlx::Result<Option<Job>> {
        let mut tx = self.tenant().await?;
        sqlx::query_as(concat!(
            "SELECT ",
            columns!(),
            " FROM agent_jobs WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
    }

    /// A queued job is cancelled at once; a running one is asked to stop; a finished one is left as
    /// it is.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn request_cancel(&self, id: Uuid) -> sqlx::Result<Option<Job>> {
        let mut tx = self.tenant().await?;
        sqlx::query(
            "UPDATE agent_jobs SET cancel_requested = true, \
             finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END, \
             status = CASE WHEN status = 'queued' THEN 'cancelled'::agent_job_status ELSE status END \
             WHERE id = $1 AND status IN ('queued', 'running')",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        let job = sqlx::query_as(concat!(
            "SELECT ",
            columns!(),
            " FROM agent_jobs WHERE id = $1"
        ))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(job)
    }

    /// Renews the lease and says whether a cancel was asked; `None` once `owner` no longer holds the
    /// job.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn heartbeat(
        &self,
        id: Uuid,
        owner: &str,
        lease_seconds: i32,
    ) -> sqlx::Result<Option<bool>> {
        let mut tx = self.tenant().await?;
        let cancel = sqlx::query_scalar(
            "UPDATE agent_jobs SET lease_expires_at = now() + make_interval(secs => $3) \
             WHERE id = $1 AND lease_owner = $2 AND status = 'running' RETURNING cancel_requested",
        )
        .bind(id)
        .bind(owner)
        .bind(f64::from(lease_seconds))
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(cancel)
    }

    /// `false` when `owner` no longer holds the job, and nothing was written.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn finish(&self, id: Uuid, owner: &str, status: &Status) -> sqlx::Result<bool> {
        let (name, error) = match status {
            Status::Succeeded => ("succeeded", None),
            Status::Cancelled => ("cancelled", None),
            Status::Queued => ("queued", None),
            Status::Failed(code) => ("failed", Some(code.as_str())),
        };
        let mut tx = self.tenant().await?;
        let finished = sqlx::query(
            "UPDATE agent_jobs SET status = $3::agent_job_status, error_code = $4, \
             finished_at = CASE WHEN $3 = 'queued' THEN NULL ELSE now() END, lease_owner = NULL, lease_expires_at = NULL \
             WHERE id = $1 AND lease_owner = $2 AND status = 'running'",
        )
        .bind(id)
        .bind(owner)
        .bind(name)
        .bind(error)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(finished.rows_affected() > 0)
    }

    /// The number of the event within its job: 1, 2, 3...
    ///
    /// # Errors
    /// If the database fails.
    pub async fn append_event(&self, job: Uuid, data: &Value) -> sqlx::Result<i32> {
        let mut tx = self.tenant().await?;
        let seq = append_event_in(&mut tx, &self.org_id, job, data).await?;
        tx.commit().await?;
        Ok(seq)
    }

    /// # Errors
    /// If the database fails.
    pub async fn latest_event_of_type(&self, job: Uuid, kind: &str) -> sqlx::Result<Option<Value>> {
        let mut tx = self.tenant().await?;
        sqlx::query_scalar(
            "SELECT data FROM agent_job_events WHERE job_id = $1 AND data->>'type' = $2 ORDER BY seq DESC LIMIT 1",
        )
        .bind(job)
        .bind(kind)
        .fetch_optional(&mut *tx)
        .await
    }

    /// Events after `seq`, as `(seq, data)`.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn events_after(
        &self,
        job: Uuid,
        seq: i32,
        limit: i64,
    ) -> sqlx::Result<Vec<(i32, Value)>> {
        let mut tx = self.tenant().await?;
        sqlx::query_as(
            "SELECT seq, data FROM agent_job_events WHERE job_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
        )
        .bind(job)
        .bind(seq)
        .bind(limit)
        .fetch_all(&mut *tx)
        .await
    }
}
