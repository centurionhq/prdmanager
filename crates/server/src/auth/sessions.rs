//! The `session` rows better-auth reads and writes. Every row deleted here is announced on Postgres
//! ([`REVOKED_CHANNEL`]), in the same statement, so that the Node server closes what its user has
//! open (`packages/server/src/auth/session-revocation-listener.ts`).

use chrono::{DateTime, Duration, Utc};
use sqlx::{PgExecutor, PgPool};

use super::random_id;

/// How long a session lasts, and each renewal of it.
pub const SESSION_SECONDS: i64 = 7 * 24 * 60 * 60;
/// How long a session goes without being renewed; also all it lasts without `rememberMe`.
const DAY_SECONDS: i64 = 24 * 60 * 60;
/// The `NOTIFY` channel; its payload is the user id.
pub const REVOKED_CHANNEL: &str = "prdm_session_revoked";

/// What the row records about who signed in.
#[derive(Debug, Clone, Copy, Default)]
pub struct Client<'a> {
    pub ip: &'a str,
    pub user_agent: &'a str,
}

/// A session that [`renew`] found alive.
#[derive(Debug, Clone)]
pub struct Live {
    pub user_id: String,
    pub expires_at: DateTime<Utc>,
    /// The expiry moved: the response must carry [`super::Cookies::signed_in`] again.
    pub renewed: bool,
}

/// A new session of a user whose password (and second factor) the caller has checked. Returns the
/// token for the cookie.
///
/// # Errors
/// If the row cannot be written.
///
/// # Panics
/// If the system gives no randomness.
pub async fn create(
    db: impl PgExecutor<'_>,
    user_id: &str,
    remember: bool,
    client: Client<'_>,
) -> sqlx::Result<String> {
    let token = random_id();
    let seconds = if remember {
        SESSION_SECONDS
    } else {
        DAY_SECONDS
    };
    sqlx::query(
        r#"INSERT INTO "session" ("id","expiresAt","token","createdAt","updatedAt","ipAddress","userAgent","userId")
           VALUES ($1,$2,$3,now(),now(),$4,$5,$6)"#,
    )
    .bind(random_id())
    .bind(Utc::now() + Duration::seconds(seconds))
    .bind(&token)
    .bind(client.ip)
    .bind(client.user_agent)
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(token)
}

/// `getSession` of better-auth: deletes an expired row and renews one that was not renewed for a day.
///
/// Only for `/api/auth/*`, which sends the cookie back to the browser: anywhere else the row would
/// outlive the cookie. Everything else reads the session without renewing it ([`super::Session`]).
/// `dont_remember` says whether the request carries that signed cookie.
///
/// # Errors
/// If the database fails.
pub async fn renew(pool: &PgPool, token: &str, dont_remember: bool) -> sqlx::Result<Option<Live>> {
    let row: Option<(String, DateTime<Utc>)> =
        sqlx::query_as(r#"SELECT "userId", "expiresAt" FROM "session" WHERE "token" = $1"#)
            .bind(token)
            .fetch_optional(pool)
            .await?;
    let Some((user_id, mut expires_at)) = row else {
        return Ok(None);
    };
    let now = Utc::now();
    if expires_at < now {
        delete(pool, token).await?;
        return Ok(None);
    }
    let due = expires_at - Duration::seconds(SESSION_SECONDS - DAY_SECONDS) <= now;
    let renewed = due && !dont_remember;
    if renewed {
        expires_at = now + Duration::seconds(SESSION_SECONDS);
        let updated = sqlx::query(
            r#"UPDATE "session" SET "expiresAt" = $2, "updatedAt" = $3 WHERE "token" = $1"#,
        )
        .bind(token)
        .bind(expires_at)
        .bind(now)
        .execute(pool)
        .await?;
        // Revoked in between.
        if updated.rows_affected() == 0 {
            return Ok(None);
        }
    }
    Ok(Some(Live {
        user_id,
        expires_at,
        renewed,
    }))
}

/// Announces that what `user_id` has open must be closed: a membership or a role was taken from
/// them. Their sessions stay. Inside a transaction, it waits for the commit.
///
/// # Errors
/// If the database fails.
pub async fn announce_revoked(db: impl PgExecutor<'_>, user_id: &str) -> sqlx::Result<()> {
    sqlx::query("SELECT pg_notify($1, $2)")
        .bind(REVOKED_CHANNEL)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Ends one session. Inside a transaction, the announcement waits for the commit.
///
/// # Errors
/// If the database fails.
pub async fn delete(db: impl PgExecutor<'_>, token: &str) -> sqlx::Result<()> {
    sqlx::query(
        r#"WITH gone AS (DELETE FROM "session" WHERE "token" = $1 RETURNING "userId")
           SELECT pg_notify($2, "userId") FROM gone"#,
    )
    .bind(token)
    .bind(REVOKED_CHANNEL)
    .execute(db)
    .await?;
    Ok(())
}

/// Ends every session of a user (password reset or change). Returns how many there were.
///
/// # Errors
/// If the database fails.
pub async fn delete_all(db: impl PgExecutor<'_>, user_id: &str) -> sqlx::Result<u64> {
    let done = sqlx::query(
        r#"WITH gone AS (DELETE FROM "session" WHERE "userId" = $1 RETURNING "userId")
           SELECT pg_notify($2, "userId") FROM gone"#,
    )
    .bind(user_id)
    .bind(REVOKED_CHANNEL)
    .execute(db)
    .await?;
    Ok(done.rows_affected())
}
