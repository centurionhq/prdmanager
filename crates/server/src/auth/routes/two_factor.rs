//! Turning two-factor on and off: `/two-factor/enable`, `get-totp-uri` and `disable`. All three ask
//! for the password.

use serde_json::{json, Value};

use super::{
    call::{Call, Current},
    records::{password_of, User},
    reply::{codes, Failure, Reply},
    request::{self, Kind},
    secrets,
};
use crate::{
    auth::{password, random_id},
    error::ApiError,
};

async fn check_password(call: &Call<'_>, current: &Current, body: &Value) -> Result<(), Failure> {
    let given = request::text(body, "password").unwrap_or_default();
    if given.is_empty() {
        return Err(codes::INVALID_PASSWORD.into());
    }
    if password::too_long(given) {
        return Err(codes::PASSWORD_TOO_LONG.into());
    }
    let stored = password_of(&call.shared.pool, &current.user.id).await?;
    if password::verify(stored.as_deref(), given).await? {
        Ok(())
    } else {
        Err(codes::INVALID_PASSWORD.into())
    }
}

fn sealed(secret: &str, plain: &str) -> Result<String, Failure> {
    secrets::encrypt(secret, plain).ok_or_else(|| ApiError::internal("encryption failed").into())
}

/// A new secret and backup codes, in a row that counts once its first code is verified.
pub(super) async fn enable(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check(
        "body",
        body,
        &[
            ("password", Kind::Str),
            ("method", Kind::OptMethod),
            ("issuer", Kind::OptStr),
        ],
    )?;
    let current = call.signed_in().await?;
    check_password(call, &current, body).await?;
    if request::text(body, "method") == Some("otp") {
        return Err(codes::OTP_NOT_CONFIGURED.into());
    }
    let key = &call.shared.secret;
    let secret = secrets::new_secret();
    let backup_codes = secrets::new_backup_codes();
    let stored_secret = sealed(key, &secret)?;
    let stored_codes = sealed(key, &json!(backup_codes).to_string())?;

    let mut tx = call.shared.pool.begin().await?;
    // Two requests at once leave one row.
    sqlx::query(r#"SELECT 1 FROM "user" WHERE "id" = $1 FOR UPDATE"#)
        .bind(&current.user.id)
        .execute(&mut *tx)
        .await?;
    let existing: Option<(String, Option<bool>)> =
        sqlx::query_as(r#"SELECT "id", "verified" FROM "twoFactor" WHERE "userId" = $1 LIMIT 1"#)
            .bind(&current.user.id)
            .fetch_optional(&mut *tx)
            .await?;
    let write = match &existing {
        Some((_, verified)) if *verified != Some(false) => {
            return Err(codes::TOTP_ALREADY_ENABLED.into());
        }
        Some((id, _)) => sqlx::query(
            r#"UPDATE "twoFactor" SET "secret" = $2, "backupCodes" = $3, "verified" = false
               WHERE "id" = $1"#,
        )
        .bind(id.clone()),
        None => sqlx::query(
            r#"INSERT INTO "twoFactor" ("id","secret","backupCodes","userId","verified",
                 "failedVerificationCount")
               VALUES ($1,$2,$3,$4,false,0)"#,
        )
        .bind(random_id()),
    };
    let write = write.bind(stored_secret).bind(stored_codes);
    match existing {
        Some(_) => write.execute(&mut *tx).await?,
        None => write.bind(&current.user.id).execute(&mut *tx).await?,
    };
    tx.commit().await?;

    let issuer = request::text(body, "issuer")
        .filter(|issuer| !issuer.is_empty())
        .unwrap_or(secrets::ISSUER);
    Ok(Reply::json(json!({
        "method": "totp",
        "totpURI": secrets::totp_uri(&secret, issuer, &current.user.email),
        "backupCodes": backup_codes,
    })))
}

pub(super) async fn totp_uri(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check("body", body, &[("password", Kind::Str)])?;
    let current = call.signed_in().await?;
    let stored: String =
        sqlx::query_scalar(r#"SELECT "secret" FROM "twoFactor" WHERE "userId" = $1 LIMIT 1"#)
            .bind(&current.user.id)
            .fetch_optional(&call.shared.pool)
            .await?
            .ok_or(codes::TOTP_NOT_ENABLED)?;
    let secret = secrets::decrypt(&call.shared.secret, &stored)
        .ok_or_else(|| ApiError::internal("a TOTP secret does not decrypt"))?;
    check_password(call, &current, body).await?;
    let uri = secrets::totp_uri(&secret, secrets::ISSUER, &current.user.email);
    Ok(Reply::json(json!({ "totpURI": uri })))
}

/// Turns it off and replaces the session.
pub(super) async fn disable(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check("body", body, &[("password", Kind::Str)])?;
    let current = call.signed_in().await?;
    check_password(call, &current, body).await?;
    let mut tx = call.shared.pool.begin().await?;
    set_enabled(&mut tx, &current.user.id, false).await?;
    sqlx::query(r#"DELETE FROM "twoFactor" WHERE "userId" = $1"#)
        .bind(&current.user.id)
        .execute(&mut *tx)
        .await?;
    call.replace_session(&mut tx, &current.session).await?;
    tx.commit().await?;
    Ok(Reply::json(json!({ "status": true })))
}

pub(super) async fn set_enabled(
    tx: &mut sqlx::PgConnection,
    user_id: &str,
    enabled: bool,
) -> sqlx::Result<()> {
    sqlx::query(
        r#"UPDATE "user" SET "twoFactorEnabled" = $2, "updatedAt" = now() WHERE "id" = $1"#,
    )
    .bind(user_id)
    .bind(enabled)
    .execute(tx)
    .await?;
    Ok(())
}

/// The user's row after a change.
pub(super) async fn reload(call: &Call<'_>, user_id: &str) -> Result<User, Failure> {
    User::by_id(&call.shared.pool, user_id)
        .await?
        .ok_or_else(|| codes::INVALID_TWO_FACTOR_COOKIE.into())
}
