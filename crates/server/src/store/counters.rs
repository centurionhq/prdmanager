//! `id_counters` (`id-counters.ts`): an id is taken under the lock of its counter row and is never
//! given twice.

use sqlx::PgConnection;
use uuid::Uuid;

/// `PRD-012`.
#[must_use]
pub fn format_doc_id(kind: &str, seq: i32) -> String {
    format!("{kind}-{seq:03}")
}

const INSERT: &str = "INSERT INTO id_counters (project_id, org_id, kind, last_seq) \
    VALUES ($1, NULLIF(current_setting('app.org_id', true), ''), $2::document_kind, $3) \
    ON CONFLICT (project_id, kind) DO ";

/// The next free id of a kind. Whoever else asks for it waits until this transaction ends.
///
/// # Errors
/// If the database fails or the project is not of this organization.
pub async fn next_doc_id(
    conn: &mut PgConnection,
    project: Uuid,
    kind: &str,
) -> Result<String, sqlx::Error> {
    sqlx::query(&format!("{INSERT}NOTHING"))
        .bind(project)
        .bind(kind)
        .bind(0)
        .execute(&mut *conn)
        .await?;
    let seq: i32 = sqlx::query_scalar(
        "UPDATE id_counters SET last_seq = last_seq + 1 \
         WHERE project_id = $1 AND kind = $2::document_kind RETURNING last_seq",
    )
    .bind(project)
    .bind(kind)
    .fetch_one(conn)
    .await?;
    Ok(format_doc_id(kind, seq))
}

/// Moves the counter up to `seq`, never back.
///
/// # Errors
/// If the database fails.
pub async fn seed_at_least(
    conn: &mut PgConnection,
    project: Uuid,
    kind: &str,
    seq: i32,
) -> Result<(), sqlx::Error> {
    sqlx::query(&format!(
        "{INSERT}UPDATE SET last_seq = GREATEST(id_counters.last_seq, EXCLUDED.last_seq)"
    ))
    .bind(project)
    .bind(kind)
    .bind(seq)
    .execute(conn)
    .await?;
    Ok(())
}

/// The last id of each kind that has given one, as an id.
///
/// # Errors
/// If the database fails.
pub async fn last_ids(conn: &mut PgConnection, project: Uuid) -> Result<Vec<String>, sqlx::Error> {
    let counters: Vec<(String, i32)> = sqlx::query_as(
        "SELECT kind::text, last_seq FROM id_counters WHERE project_id = $1 AND last_seq > 0",
    )
    .bind(project)
    .fetch_all(conn)
    .await?;
    Ok(counters
        .iter()
        .map(|(kind, seq)| format_doc_id(kind, *seq))
        .collect())
}
