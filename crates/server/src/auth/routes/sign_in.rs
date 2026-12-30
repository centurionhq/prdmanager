//! `/sign-in/email`.

use axum::http::header;
use chrono::{Duration, Utc};
use serde_json::{json, Value};

use super::secrets::SECRET_ALPHABET;
use super::{
    call::Call,
    records::{password_of, User},
    reply::{codes, Failure, Reply},
    request::{self, Kind},
    verification,
};
use crate::auth::{password, random_string, Cookie};

/// How long the second step of a sign-in can take.
const CHALLENGE_SECONDS: i64 = 600;

pub(super) async fn email(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check(
        "body",
        body,
        &[
            ("email", Kind::Str),
            ("password", Kind::Str),
            ("callbackURL", Kind::OptStr),
            ("rememberMe", Kind::OptBool),
        ],
    )?;
    call.shared.origins.guard_first_login(call.headers)?;
    let email = request::text(body, "email").unwrap_or_default();
    let given = request::text(body, "password").unwrap_or_default();
    if !request::is_email(email) {
        return Err(codes::INVALID_EMAIL.into());
    }
    if password::too_long(given) {
        return Err(codes::PASSWORD_TOO_LONG.into());
    }
    let pool = &call.shared.pool;
    let user = User::by_email(pool, email).await?;
    let stored = match &user {
        Some(user) => password_of(pool, &user.id).await?,
        None => None,
    };
    // Without a stored password a hash is computed all the same.
    let right = password::verify(stored.as_deref(), given).await?;
    let Some(user) = user.filter(|_| right) else {
        return Err(codes::INVALID_EMAIL_OR_PASSWORD.into());
    };
    let remember = body.get("rememberMe") != Some(&Value::Bool(false));
    let callback = request::text(body, "callbackURL");

    let reply = if user.two_factor_enabled == Some(true) {
        challenge(call, &user, remember).await?
    } else {
        let token = call.create_session(pool, &user.id, remember).await?;
        call.set_session_cookie(&token, Some(!remember));
        let mut reply = json!({
            "redirect": callback.is_some_and(|url| !url.is_empty()),
            "token": token,
            "user": user.json(),
        });
        if let Some(url) = callback {
            reply["url"] = url.into();
        }
        Reply::json(reply)
    };
    Ok(match callback.filter(|url| !url.is_empty()) {
        Some(url) => reply.header(header::LOCATION, url),
        None => reply,
    })
}

/// The password was right and a code is still needed: no session, only a `two_factor` cookie that
/// names a short-lived row.
async fn challenge(call: &mut Call<'_>, user: &User, remember: bool) -> Result<Reply, Failure> {
    let pool = &call.shared.pool;
    let identifier = format!("2fa-{}", random_string(20, SECRET_ALPHABET));
    let expires_at = Utc::now() + Duration::seconds(CHALLENGE_SECONDS);
    verification::clean(pool).await?;
    let mut tx = pool.begin().await?;
    verification::put(&mut *tx, &identifier, &user.id, expires_at).await?;
    let attempts = format!("2fa-attempts-{identifier}");
    verification::put(&mut *tx, &attempts, "0", expires_at).await?;
    tx.commit().await?;
    let totp: bool = sqlx::query_scalar(
        r#"SELECT EXISTS(SELECT 1 FROM "twoFactor" WHERE "userId" = $1 AND "verified" IS NOT FALSE)"#,
    )
    .bind(&user.id)
    .fetch_one(pool)
    .await?;

    if remember {
        if call.dont_remember() {
            call.jar.expire(Cookie::DontRemember);
        }
    } else {
        call.jar.set(Cookie::DontRemember, "true", None);
    }
    call.clear_session(false);
    call.jar
        .set(Cookie::TwoFactor, &identifier, Some(CHALLENGE_SECONDS));
    let methods: &[&str] = if totp { &["totp"] } else { &[] };
    Ok(Reply::json(
        json!({ "twoFactorRedirect": true, "twoFactorMethods": methods }),
    ))
}
