//! Daily token quotas in Postgres (`agent/agent-quota.ts`; SDD-009, ADR-012 D13). Tokens are reserved
//! before the model is called, against the organization's bucket and the server's total at once, and
//! settled when the work ends. Both counters are shared with Node.

use chrono::{NaiveDate, Utc};
use sqlx::{PgConnection, PgPool};

use crate::store::tenant;

mod job;
pub use job::{reservation_event, settle_ended, settle_job};

/// Which quota of the organization the work spends against.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Bucket {
    Chat,
    Design,
}

impl Bucket {
    fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Design => "design",
        }
    }
}

/// The defaults are those of the Node server.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The chat bucket's daily limit per organization.
    pub daily_per_org: i64,
    pub daily_design_per_org: i64,
    /// One cap across both buckets: it protects the one shared provider key.
    pub daily_global: i64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            daily_per_org: 600_000,
            daily_design_per_org: 1_000_000,
            daily_global: 2_000_000,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    Org,
    Global,
}

/// What the provider reported beside the total.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Breakdown {
    pub cache_hit: i64,
    pub cache_miss: i64,
    pub reasoning: i64,
}

/// The day the counters count, in UTC.
#[must_use]
pub fn today() -> NaiveDate {
    Utc::now().date_naive()
}

/// Takes `tokens` of both counters of `day`, or of neither.
///
/// # Errors
/// If the database fails.
pub async fn reserve(
    pool: &PgPool,
    org: &str,
    tokens: i64,
    limits: &Limits,
    day: NaiveDate,
    bucket: Bucket,
) -> Result<Result<(), Refusal>, sqlx::Error> {
    let org_limit = match bucket {
        Bucket::Chat => limits.daily_per_org,
        Bucket::Design => limits.daily_design_per_org,
    };
    // The first reservation of a day has no row for the `WHERE` below to judge.
    if tokens > org_limit {
        return Ok(Err(Refusal::Org));
    }
    if tokens > limits.daily_global {
        return Ok(Err(Refusal::Global));
    }
    // Returning early drops the transaction, which rolls it back.
    let mut tx = tenant(pool, org).await?;
    let taken = sqlx::query(
        "INSERT INTO llm_usage (org_id, usage_date, bucket, total_tokens, request_count) \
         VALUES ($1, $2, $3::llm_usage_bucket, $4::bigint, 1) \
         ON CONFLICT (org_id, usage_date, bucket) DO UPDATE SET total_tokens = llm_usage.total_tokens + $4::bigint, \
         request_count = llm_usage.request_count + 1, updated_at = now() \
         WHERE llm_usage.total_tokens + $4::bigint <= $5::bigint",
    )
    .bind(org)
    .bind(day)
    .bind(bucket.as_str())
    .bind(tokens)
    .bind(org_limit)
    .execute(&mut *tx)
    .await?;
    if taken.rows_affected() == 0 {
        return Ok(Err(Refusal::Org));
    }
    let taken = sqlx::query(
        "INSERT INTO llm_global_usage (usage_date, total_tokens, request_count) VALUES ($1, $2::bigint, 1) \
         ON CONFLICT (usage_date) DO UPDATE SET total_tokens = llm_global_usage.total_tokens + $2::bigint, \
         request_count = llm_global_usage.request_count + 1, updated_at = now() \
         WHERE llm_global_usage.total_tokens + $2::bigint <= $3::bigint",
    )
    .bind(day)
    .bind(tokens)
    .bind(limits.daily_global)
    .execute(&mut *tx)
    .await?;
    if taken.rows_affected() == 0 {
        return Ok(Err(Refusal::Global));
    }
    tx.commit().await?;
    Ok(Ok(()))
}

/// Adjusts both counters by what was really spent. The room was already taken, so no limit is asked.
///
/// # Errors
/// If the database fails.
pub async fn reconcile(
    pool: &PgPool,
    org: &str,
    reserved: i64,
    spent: i64,
    day: NaiveDate,
    bucket: Bucket,
    breakdown: Breakdown,
) -> Result<(), sqlx::Error> {
    let mut tx = tenant(pool, org).await?;
    reconcile_in(&mut tx, org, reserved, spent, day, bucket, breakdown).await?;
    tx.commit().await
}

/// [`reconcile`] within a transaction of the organization.
async fn reconcile_in(
    conn: &mut PgConnection,
    org: &str,
    reserved: i64,
    spent: i64,
    day: NaiveDate,
    bucket: Bucket,
    breakdown: Breakdown,
) -> Result<(), sqlx::Error> {
    let delta = spent - reserved;
    if delta == 0 && breakdown == Breakdown::default() {
        return Ok(());
    }
    sqlx::query(
        "UPDATE llm_usage SET total_tokens = total_tokens + $1::bigint, cache_hit_tokens = cache_hit_tokens + $2::bigint, \
         cache_miss_tokens = cache_miss_tokens + $3::bigint, reasoning_tokens = reasoning_tokens + $4::bigint, updated_at = now() \
         WHERE org_id = $5 AND usage_date = $6 AND bucket = $7::llm_usage_bucket",
    )
    .bind(delta)
    .bind(breakdown.cache_hit)
    .bind(breakdown.cache_miss)
    .bind(breakdown.reasoning)
    .bind(org)
    .bind(day)
    .bind(bucket.as_str())
    .execute(&mut *conn)
    .await?;
    sqlx::query("UPDATE llm_global_usage SET total_tokens = total_tokens + $1::bigint, updated_at = now() WHERE usage_date = $2")
        .bind(delta)
        .bind(day)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// What the organization has spent of `day`, as `(chat, design)`.
///
/// # Errors
/// If the database fails.
pub async fn usage(pool: &PgPool, org: &str, day: NaiveDate) -> Result<(i64, i64), sqlx::Error> {
    let mut tx = tenant(pool, org).await?;
    let (chat, design): (i64, i64) = sqlx::query_as(
        "SELECT coalesce(sum(total_tokens) FILTER (WHERE bucket = 'chat'), 0)::bigint, \
         coalesce(sum(total_tokens) FILTER (WHERE bucket = 'design'), 0)::bigint \
         FROM llm_usage WHERE org_id = $1 AND usage_date = $2",
    )
    .bind(org)
    .bind(day)
    .fetch_one(&mut *tx)
    .await?;
    Ok((chat.max(0), design.max(0)))
}
