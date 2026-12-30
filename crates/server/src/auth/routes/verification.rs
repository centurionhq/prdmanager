//! The `verification` rows: reset tokens and pending two-factor sign-ins. Their identifier is
//! stored hashed (`storeIdentifier: 'hashed'`).

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use sha2::{Digest, Sha256};
use sqlx::PgExecutor;

use crate::auth::random_id;

fn hashed(identifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(identifier))
}

pub(super) async fn put(
    db: impl PgExecutor<'_>,
    identifier: &str,
    value: &str,
    expires_at: DateTime<Utc>,
) -> sqlx::Result<()> {
    sqlx::query(
        r#"INSERT INTO "verification" ("id","identifier","value","expiresAt","createdAt","updatedAt")
           VALUES ($1,$2,$3,$4,now(),now())"#,
    )
    .bind(random_id())
    .bind(hashed(identifier))
    .bind(value)
    .bind(expires_at)
    .execute(db)
    .await?;
    Ok(())
}

/// The value and expiry of a row that is still alive.
pub(super) async fn find(
    db: impl PgExecutor<'_>,
    identifier: &str,
) -> sqlx::Result<Option<(String, DateTime<Utc>)>> {
    sqlx::query_as(
        r#"SELECT "value", "expiresAt" FROM "verification"
           WHERE "identifier" = $1 AND "expiresAt" > now() ORDER BY "createdAt" DESC LIMIT 1"#,
    )
    .bind(hashed(identifier))
    .fetch_optional(db)
    .await
}

/// Takes the row, so that only one request gets it. An expired one is removed and not returned.
pub(super) async fn consume(
    db: impl PgExecutor<'_>,
    identifier: &str,
) -> sqlx::Result<Option<String>> {
    let rows: Vec<(String, DateTime<Utc>)> = sqlx::query_as(
        r#"DELETE FROM "verification" WHERE "identifier" = $1 RETURNING "value", "expiresAt""#,
    )
    .bind(hashed(identifier))
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .find(|(_, expires_at)| *expires_at > Utc::now())
        .map(|(value, _)| value))
}

/// Better-auth clears the expired rows as it goes.
pub(super) async fn clean(db: impl PgExecutor<'_>) -> sqlx::Result<()> {
    sqlx::query(r#"DELETE FROM "verification" WHERE "expiresAt" < now()"#)
        .execute(db)
        .await?;
    Ok(())
}
