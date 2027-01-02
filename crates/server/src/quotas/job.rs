//! What a job holds of the day's quota, noted on the job so that it is given back exactly once: by the
//! attempt that took it, or by whoever finds it left over by a dead one. Each is decided under the job's
//! row, in the transaction that moves the counters.

use chrono::NaiveDate;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use super::{reconcile_in, Breakdown, Bucket};
use crate::{jobs::append_event_in, store::tenant};

/// `{holder, day, tokens}`: what one attempt holds now.
const RESERVATION_EVENT: &str = "reservation";
const SETTLED_EVENT: &str = "settled";

#[must_use]
pub fn reservation_event(holder: Uuid, day: NaiveDate, tokens: u64) -> Value {
    json!({ "type": RESERVATION_EVENT, "holder": holder, "day": day.to_string(), "tokens": tokens })
}

/// Settles what is still held of a design job by `holder`, or by any attempt without one: charged
/// `spent`, or else what the calls of that attempt reported. What was settled before is left alone.
///
/// # Errors
/// If the database fails.
pub async fn settle_job(
    pool: &PgPool,
    org: &str,
    job: Uuid,
    holder: Option<Uuid>,
    spent: Option<i64>,
    breakdown: Breakdown,
) -> Result<(), sqlx::Error> {
    let mut tx = tenant(pool, org).await?;
    sqlx::query("SELECT id FROM agent_jobs WHERE id = $1 FOR UPDATE")
        .bind(job)
        .execute(&mut *tx)
        .await?;
    let held: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT data->>'holder', data->>'day', (data->>'tokens')::bigint FROM ( \
           SELECT DISTINCT ON (data->>'holder') data FROM agent_job_events \
           WHERE job_id = $1 AND data->>'type' IN ($2, $3) ORDER BY data->>'holder', seq DESC) latest \
         WHERE data->>'type' = $2 AND data->>'holder' IS NOT NULL AND ($4::text IS NULL OR data->>'holder' = $4)",
    )
    .bind(job)
    .bind(RESERVATION_EVENT)
    .bind(SETTLED_EVENT)
    .bind(holder.map(|holder| holder.to_string()))
    .fetch_all(&mut *tx)
    .await?;
    for (holder, day, tokens) in held {
        let Ok(day) = day.parse() else { continue };
        let spent = match spent {
            Some(spent) => spent,
            None => {
                sqlx::query_scalar(
                    "SELECT coalesce(sum((data->>'totalTokens')::bigint), 0)::bigint FROM agent_job_events \
                     WHERE job_id = $1 AND data->>'type' = 'usage' AND data->>'holder' = $2",
                )
                .bind(job)
                .bind(&holder)
                .fetch_one(&mut *tx)
                .await?
            }
        };
        let settled = json!({ "type": SETTLED_EVENT, "holder": holder });
        append_event_in(&mut tx, org, job, &settled).await?;
        reconcile_in(&mut tx, org, tokens, spent, day, Bucket::Design, breakdown).await?;
    }
    tx.commit().await
}

/// Settles what ended jobs of the organization still hold of `day`: the claim fails a job whose last
/// attempt died without running anything, so nobody else would.
///
/// # Errors
/// If the database fails.
pub async fn settle_ended(pool: &PgPool, org: &str, day: NaiveDate) -> Result<(), sqlx::Error> {
    let mut tx = tenant(pool, org).await?;
    let jobs: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT j.id FROM agent_jobs j JOIN agent_job_events e ON e.job_id = j.id \
         WHERE j.kind = 'design' AND j.status IN ('succeeded', 'failed', 'cancelled') \
         AND j.finished_at >= ($3::date)::timestamp AT TIME ZONE 'UTC' \
         AND e.data->>'type' = $1 AND e.data->>'day' = $3 AND NOT EXISTS ( \
           SELECT 1 FROM agent_job_events s WHERE s.job_id = j.id AND s.seq > e.seq \
           AND s.data->>'type' = $2 AND s.data->>'holder' = e.data->>'holder')",
    )
    .bind(RESERVATION_EVENT)
    .bind(SETTLED_EVENT)
    .bind(day.to_string())
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    for job in jobs {
        settle_job(pool, org, job, None, None, Breakdown::default()).await?;
    }
    Ok(())
}
