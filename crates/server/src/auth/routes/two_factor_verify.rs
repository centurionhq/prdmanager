//! Checking a second factor: the code of the app (`/two-factor/verify-totp`) or a backup code
//! (`/two-factor/verify-backup-code`), with the same limits for both: five tries per sign-in, and
//! ten wrong ones in a row lock the account for fifteen minutes.
//!
//! With a session it confirms an enrollment; without one it is the second step of a sign-in, named
//! by the `two_factor` cookie.

use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use sqlx::PgConnection;
use subtle::ConstantTimeEq;

use super::{
    call::{Call, Current},
    records::User,
    reply::{codes, Error, Failure, Reply},
    request::{self, Kind},
    secrets,
    two_factor::{reload, set_enabled},
    verification,
};
use crate::{auth::Cookie, error::ApiError};

const ALLOWED_ATTEMPTS: u32 = 5;
const MAX_FAILURES: i32 = 10;

#[derive(sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
struct TwoFactor {
    id: String,
    secret: String,
    backup_codes: String,
    verified: Option<bool>,
    locked_until: Option<DateTime<Utc>>,
}

/// Who is giving a code.
enum Step {
    /// Signed in already.
    Session(Box<Current>),
    /// Between the password and the session.
    SignIn {
        user: Box<User>,
        challenge: String,
        expires_at: DateTime<Utc>,
    },
}

impl Step {
    fn user(&self) -> &User {
        match self {
            Self::Session(current) => &current.user,
            Self::SignIn { user, .. } => user,
        }
    }
}

/// What the code was checked against.
#[derive(Clone, Copy)]
enum Factor<'a> {
    Totp(&'a str),
    Backup(&'a str),
}

impl Factor<'_> {
    fn refusal(self) -> Error {
        match self {
            Self::Totp(_) => codes::INVALID_CODE,
            Self::Backup(_) => codes::INVALID_BACKUP_CODE,
        }
    }

    fn not_enabled(self) -> Error {
        match self {
            Self::Totp(_) => codes::TOTP_NOT_ENABLED,
            Self::Backup(_) => codes::BACKUP_CODES_NOT_ENABLED,
        }
    }
}

pub(super) async fn totp(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check("body", body, &[("code", Kind::Str)])?;
    verify(
        call,
        Factor::Totp(request::text(body, "code").unwrap_or_default()),
    )
    .await
}

pub(super) async fn backup_code(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check("body", body, &[("code", Kind::Str)])?;
    verify(
        call,
        Factor::Backup(request::text(body, "code").unwrap_or_default()),
    )
    .await
}

async fn step(call: &mut Call<'_>) -> Result<Step, Failure> {
    if let Some(current) = call.current(true).await? {
        return Ok(Step::Session(Box::new(current)));
    }
    let challenge = call
        .cookie(Cookie::TwoFactor)
        .ok_or(codes::INVALID_TWO_FACTOR_COOKIE)?;
    let (user_id, expires_at) = verification::find(&call.shared.pool, &challenge)
        .await?
        .ok_or(codes::INVALID_TWO_FACTOR_COOKIE)?;
    let user = reload(call, &user_id).await?;
    Ok(Step::SignIn {
        user: Box::new(user),
        challenge,
        expires_at,
    })
}

async fn two_factor(call: &Call<'_>, user_id: &str) -> sqlx::Result<Option<TwoFactor>> {
    sqlx::query_as(r#"SELECT * FROM "twoFactor" WHERE "userId" = $1 LIMIT 1"#)
        .bind(user_id)
        .fetch_optional(&call.shared.pool)
        .await
}

/// A lock that has run out starts the count again.
async fn check_lock(call: &Call<'_>, row: &TwoFactor) -> Result<(), Failure> {
    let Some(until) = row.locked_until else {
        return Ok(());
    };
    if until > Utc::now() {
        return Err(codes::ACCOUNT_TEMPORARILY_LOCKED.into());
    }
    sqlx::query(
        r#"UPDATE "twoFactor" SET "failedVerificationCount" = 0, "lockedUntil" = NULL
           WHERE "id" = $1 AND "lockedUntil" <= now()"#,
    )
    .bind(&row.id)
    .execute(&call.shared.pool)
    .await?;
    Ok(())
}

/// The new list of backup codes when `code` is one of those of the row.
fn spend(key: &str, row: &TwoFactor, code: &str) -> Result<Option<String>, Failure> {
    let broken = || ApiError::internal("backup codes do not decrypt");
    let plain = secrets::decrypt(key, &row.backup_codes).ok_or_else(broken)?;
    let mut left: Vec<String> = serde_json::from_str(&plain).map_err(|_| broken())?;
    let before = left.len();
    left.retain(|kept| !bool::from(kept.as_bytes().ct_eq(code.as_bytes())));
    if left.len() == before {
        return Ok(None);
    }
    let sealed = secrets::encrypt(key, &json!(left).to_string()).ok_or_else(broken)?;
    Ok(Some(sealed))
}

/// Whether the code is right, and for a backup code what remains of the list.
fn check(key: &str, row: &TwoFactor, factor: Factor) -> Result<(bool, Option<String>), Failure> {
    match factor {
        Factor::Totp(code) => {
            let secret = secrets::decrypt(key, &row.secret)
                .ok_or_else(|| ApiError::internal("a TOTP secret does not decrypt"))?;
            let right = secrets::totp_matches(&secret, code, Utc::now().timestamp());
            Ok((right, None))
        }
        Factor::Backup(code) => {
            let left = spend(key, row, code)?;
            Ok((left.is_some(), left))
        }
    }
}

/// Stores the backup codes that remain, only if nobody spent one meanwhile.
async fn store_codes(
    tx: &mut PgConnection,
    row: &TwoFactor,
    left: Option<String>,
) -> Result<(), Failure> {
    let Some(left) = left else { return Ok(()) };
    let done = sqlx::query(
        r#"UPDATE "twoFactor" SET "backupCodes" = $3 WHERE "id" = $1 AND "backupCodes" = $2"#,
    )
    .bind(&row.id)
    .bind(&row.backup_codes)
    .bind(left)
    .execute(tx)
    .await?;
    if done.rows_affected() == 1 {
        Ok(())
    } else {
        Err(Failure::Auth {
            status: axum::http::StatusCode::CONFLICT,
            code: "CONFLICT",
            message: "Failed to verify backup code. Please try again.".into(),
        })
    }
}

async fn record_failure(tx: &mut PgConnection, id: &str) -> sqlx::Result<()> {
    sqlx::query(
        r#"UPDATE "twoFactor" SET
             "failedVerificationCount" = COALESCE("failedVerificationCount", 0) + 1,
             "lockedUntil" = CASE WHEN COALESCE("failedVerificationCount", 0) + 1 >= $2
               THEN now() + interval '15 minutes' ELSE "lockedUntil" END
           WHERE "id" = $1"#,
    )
    .bind(id)
    .bind(MAX_FAILURES)
    .execute(tx)
    .await?;
    Ok(())
}

async fn verify(call: &mut Call<'_>, factor: Factor<'_>) -> Result<Reply, Failure> {
    let step = step(call).await?;
    let row = two_factor(call, &step.user().id)
        .await?
        .ok_or_else(|| factor.not_enabled())?;
    match step {
        Step::Session(current) => confirm(call, *current, &row, factor).await,
        Step::SignIn {
            user,
            challenge,
            expires_at,
        } => {
            if matches!(factor, Factor::Totp(_)) && row.verified == Some(false) {
                return Err(codes::TOTP_NOT_ENABLED.into());
            }
            check_lock(call, &row).await?;
            sign_in(call, &user, &row, factor, &challenge, expires_at).await
        }
    }
}

/// With a session: the first right code of an enrollment turns two-factor on.
async fn confirm(
    call: &mut Call<'_>,
    current: Current,
    row: &TwoFactor,
    factor: Factor<'_>,
) -> Result<Reply, Failure> {
    let (right, left) = check(&call.shared.secret, row, factor)?;
    if !right {
        return Err(factor.refusal().into());
    }
    let mut tx = call.shared.pool.begin().await?;
    store_codes(&mut tx, row, left).await?;
    if matches!(factor, Factor::Totp(_)) && row.verified != Some(true) {
        if current.user.two_factor_enabled != Some(true) {
            set_enabled(&mut tx, &current.user.id, true).await?;
            call.replace_session(&mut tx, &current.session).await?;
        }
        sqlx::query(r#"UPDATE "twoFactor" SET "verified" = true WHERE "id" = $1"#)
            .bind(&row.id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    // Node answers with what it read before the change, the replaced token included.
    Ok(Reply::json(
        json!({ "token": current.session.token, "user": current.user.json() }),
    ))
}

/// The second step of a sign-in: one transaction takes the try, so that no two requests share one.
async fn sign_in(
    call: &mut Call<'_>,
    user: &User,
    row: &TwoFactor,
    factor: Factor<'_>,
    challenge: &str,
    expires_at: DateTime<Utc>,
) -> Result<Reply, Failure> {
    let attempts_id = format!("2fa-attempts-{challenge}");
    let mut tx = call.shared.pool.begin().await?;
    let attempts = verification::consume(&mut *tx, &attempts_id)
        .await?
        .ok_or(codes::INVALID_TWO_FACTOR_COOKIE)?;
    let attempts: u32 = attempts.parse().unwrap_or(ALLOWED_ATTEMPTS);
    if attempts >= ALLOWED_ATTEMPTS {
        verification::consume(&mut *tx, challenge).await?;
        tx.commit().await?;
        call.jar.expire(Cookie::TwoFactor);
        return Err(codes::TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE.into());
    }
    let (right, left) = check(&call.shared.secret, row, factor)?;
    if !right {
        let next = (attempts + 1).to_string();
        verification::put(&mut *tx, &attempts_id, &next, expires_at).await?;
        record_failure(&mut tx, &row.id).await?;
        tx.commit().await?;
        return Err(factor.refusal().into());
    }
    store_codes(&mut tx, row, left).await?;
    sqlx::query(
        r#"UPDATE "twoFactor" SET "failedVerificationCount" = 0, "lockedUntil" = NULL
           WHERE "id" = $1"#,
    )
    .bind(&row.id)
    .execute(&mut *tx)
    .await?;
    if matches!(factor, Factor::Totp(_)) && row.verified != Some(true) {
        sqlx::query(r#"UPDATE "twoFactor" SET "verified" = true WHERE "id" = $1"#)
            .bind(&row.id)
            .execute(&mut *tx)
            .await?;
    }
    if verification::consume(&mut *tx, challenge).await?.is_none() {
        tx.commit().await?;
        call.jar.expire(Cookie::TwoFactor);
        return Err(codes::INVALID_TWO_FACTOR_COOKIE.into());
    }
    let remember = !call.dont_remember();
    let token = call.create_session(&mut *tx, &user.id, remember).await?;
    tx.commit().await?;
    call.set_session_cookie(&token, None);
    call.jar.expire(Cookie::TwoFactor);
    Ok(Reply::json(json!({ "token": token, "user": user.json() })))
}
