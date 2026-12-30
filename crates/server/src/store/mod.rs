//! What the writes read and write in Postgres and `FalkorDB` (SDD-178).
//!
//! Every function takes the connection of a transaction opened with `AppState::tenant` (or
//! [`tenant`]) as `prdm_app`: row level security scopes it to the organization, and the inserts take
//! `org_id` from that same setting. Node writes these tables at the same time, so the locks are its
//! advisory locks.

pub mod audit;
pub mod code_state;
pub mod counters;
pub mod documents;
pub mod graph;

use sqlx::{PgConnection, PgPool, Postgres, Transaction};
use uuid::Uuid;

/// `WRITE_LOCK_SALT`, `PROJECTION_LOCK_SALT` and `DOC_UPDATES_LOCK_SALT` of Node.
const WRITE_LOCK_SALT: i64 = 0;
const PROJECTION_LOCK_SALT: i64 = 1;
const DOC_UPDATES_LOCK_SALT: i64 = 0x5044_5530;

#[derive(Debug)]
pub enum StoreError {
    Database(sqlx::Error),
    Graph(redis::RedisError),
    /// The write does not hold: the message is the one Node gives.
    Refused(String),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Database(error) => error.fmt(f),
            Self::Graph(error) => error.fmt(f),
            Self::Refused(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<sqlx::Error> for StoreError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

impl From<redis::RedisError> for StoreError {
    fn from(error: redis::RedisError) -> Self {
        Self::Graph(error)
    }
}

/// A transaction that sees the rows of `org_id`, like `withTenantTx` in Node.
///
/// # Errors
/// If there is no connection to be had.
pub async fn tenant(
    pool: &PgPool,
    org_id: &str,
) -> Result<Transaction<'static, Postgres>, sqlx::Error> {
    let mut tx = pool.begin().await?;
    set_org(&mut tx, org_id).await?;
    Ok(tx)
}

pub(crate) async fn set_org(conn: &mut PgConnection, org_id: &str) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT set_config('app.org_id', $1, true)")
        .bind(org_id)
        .execute(conn)
        .await?;
    Ok(())
}

async fn advisory(
    conn: &mut PgConnection,
    function: &str,
    id: Uuid,
    salt: i64,
) -> Result<(), sqlx::Error> {
    let statement = format!("SELECT {function}(hashtextextended($1::text, $2))");
    sqlx::query(&statement)
        .bind(id.to_string())
        .bind(salt)
        .execute(conn)
        .await?;
    Ok(())
}

/// The lock every write of a project takes, until the transaction ends.
///
/// # Errors
/// If the database fails.
pub async fn lock_project(conn: &mut PgConnection, project: Uuid) -> Result<(), sqlx::Error> {
    advisory(conn, "pg_advisory_xact_lock", project, WRITE_LOCK_SALT).await
}

/// The lock on the `doc_updates` of one document, until the transaction ends.
///
/// # Errors
/// If the database fails.
pub async fn lock_document(conn: &mut PgConnection, document: Uuid) -> Result<(), sqlx::Error> {
    advisory(
        conn,
        "pg_advisory_xact_lock",
        document,
        DOC_UPDATES_LOCK_SALT,
    )
    .await
}

/// The session lock of the graph publication: a writer never waits for it.
///
/// # Errors
/// If the database fails.
pub async fn lock_projection(conn: &mut PgConnection, project: Uuid) -> Result<(), sqlx::Error> {
    advisory(conn, "pg_advisory_lock", project, PROJECTION_LOCK_SALT).await
}

/// # Errors
/// If the database fails.
pub async fn unlock_projection(conn: &mut PgConnection, project: Uuid) -> Result<(), sqlx::Error> {
    advisory(conn, "pg_advisory_unlock", project, PROJECTION_LOCK_SALT).await
}
