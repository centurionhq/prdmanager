//! The superadmin bootstrap of `packages/server/src/cli`: the only way `platform_admins` gets a
//! row. The user, its password, the second factor and the row are written together, and only once
//! the operator has given a code of the authenticator app.

use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};
use sqlx::PgPool;

use super::{request::is_email, secrets};
use crate::{
    auth::{password, random_id},
    store::audit,
};

/// What the operator is asked, and told. The password must be read without echo.
pub trait Operator {
    /// # Errors
    /// If there is nothing to read.
    fn ask(&mut self, question: &str) -> std::io::Result<String>;
    /// # Errors
    /// If there is nothing to read.
    fn ask_hidden(&mut self, question: &str) -> std::io::Result<String>;
    fn tell(&mut self, line: &str);
}

const EXISTS: &str =
    "a platform superadmin already exists; pass --additional to create another one";

type Failed = Box<dyn std::error::Error + Send + Sync>;

async fn refuse_a_second(db: impl sqlx::PgExecutor<'_>, additional: bool) -> Result<(), Failed> {
    let admins: i64 = sqlx::query_scalar("SELECT count(*) FROM platform_admins")
        .fetch_one(db)
        .await?;
    if admins > 0 && !additional {
        return Err(EXISTS.into());
    }
    Ok(())
}

/// Creates a superadmin with two-factor already on. `pool` connects with `DATABASE_MIGRATION_URL`:
/// `prdm_app` cannot write `platform_admins`. `secret` is `BETTER_AUTH_SECRET`.
///
/// # Errors
/// If there is already one and `additional` is false, the answers do not hold or the database fails.
/// Nothing is written then.
pub async fn bootstrap_superadmin(
    pool: &PgPool,
    secret: &str,
    additional: bool,
    operator: &mut impl Operator,
) -> Result<(), Failed> {
    refuse_a_second(pool, additional).await?;
    let email = operator.ask("Superadmin email: ")?.trim().to_owned();
    let name = operator.ask("Superadmin name: ")?.trim().to_owned();
    let given = operator.ask_hidden("Superadmin password (hidden): ")?;
    if !is_email(&email) {
        return Err("Invalid email".into());
    }
    if !password::length_ok(&given) {
        return Err("the password must have between 12 and 128 characters".into());
    }
    let stored = email.to_lowercase();
    let taken: bool =
        sqlx::query_scalar(r#"SELECT EXISTS(SELECT 1 FROM "user" WHERE "email" = $1)"#)
            .bind(&stored)
            .fetch_one(pool)
            .await?;
    if taken {
        return Err("User already exists. Use another email.".into());
    }
    let hash = password::hash(&given).await.map_err(|_| "hashing failed")?;

    let totp = secrets::new_secret();
    operator.tell(&format!(
        "Scan this URI with your authenticator app (shown once, never logged): {}",
        secrets::totp_uri(&totp, secrets::ISSUER, &stored)
    ));
    let code = operator.ask("Enter the 6-digit code from your authenticator app: ")?;
    if !secrets::totp_matches(&totp, code.trim(), Utc::now().timestamp()) {
        return Err("Invalid code".into());
    }
    let sealed = |plain: &str| secrets::encrypt(secret, plain).ok_or("encryption failed");
    let backup_codes: Value = json!(secrets::new_backup_codes());

    let user_id = random_id();
    let mut tx = pool.begin().await?;
    // Two runs at once make one superadmin.
    sqlx::query("LOCK TABLE platform_admins IN EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    refuse_a_second(&mut *tx, additional).await?;
    sqlx::query(
        r#"INSERT INTO "user" ("id","name","email","emailVerified","twoFactorEnabled","createdAt",
             "updatedAt") VALUES ($1,$2,$3,false,true,now(),now())"#,
    )
    .bind(&user_id)
    .bind(&name)
    .bind(&stored)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"INSERT INTO "account" ("id","accountId","providerId","userId","password","createdAt",
             "updatedAt") VALUES ($1,$2,'credential',$2,$3,now(),now())"#,
    )
    .bind(random_id())
    .bind(&user_id)
    .bind(hash)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r#"INSERT INTO "twoFactor" ("id","secret","backupCodes","userId","verified",
             "failedVerificationCount") VALUES ($1,$2,$3,$4,true,0)"#,
    )
    .bind(random_id())
    .bind(sealed(&totp)?)
    .bind(sealed(&backup_codes.to_string())?)
    .bind(&user_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO platform_admins (user_id) VALUES ($1)")
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    let metadata = json!({ "email": email, "additional": additional, "totpEnrolled": true });
    let entry = audit::PlatformEntry {
        actor_type: "system",
        actor_id: &user_id,
        action: "platform.superadmin.bootstrapped",
        target: &user_id,
        metadata: metadata.as_object().cloned().unwrap_or_default(),
        ip: None,
        user_agent: None,
    };
    audit::record_platform(&mut *tx, &entry).await?;
    tx.commit().await?;

    let now = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    operator.tell(&format!(
        "Superadmin created: {email} (user {user_id}) at {now}"
    ));
    Ok(())
}
