//! Changing a password, and resetting a forgotten one by mail.

use chrono::{Duration, Utc};
use reqwest::Url;
use serde_json::{json, Value};

use super::{
    call::Call,
    records::{password_of, User},
    reply::{codes, validation, Failure, Reply},
    request::{self, Kind},
    verification,
};
use crate::auth::{mail, password, random_id, sessions};

/// How long the link of a reset mail works.
const RESET_SECONDS: i64 = 3600;

fn check_length(new: &str) -> Result<(), Failure> {
    if password::length_ok(new) {
        Ok(())
    } else if password::too_long(new) {
        Err(codes::PASSWORD_TOO_LONG.into())
    } else {
        Err(codes::PASSWORD_TOO_SHORT.into())
    }
}

/// Ends every other session, whatever the request says, and answers with a new one.
pub(super) async fn change(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check(
        "body",
        body,
        &[("newPassword", Kind::Str), ("currentPassword", Kind::Str)],
    )?;
    let current = call.signed_in().await?;
    let new = request::text(body, "newPassword").unwrap_or_default();
    let old = request::text(body, "currentPassword").unwrap_or_default();
    check_length(new)?;
    if password::too_long(old) {
        return Err(codes::PASSWORD_TOO_LONG.into());
    }
    let pool = &call.shared.pool;
    let stored = password_of(pool, &current.user.id)
        .await?
        .ok_or(codes::CREDENTIAL_ACCOUNT_NOT_FOUND)?;
    if !password::verify(Some(&stored), old).await? {
        return Err(codes::INVALID_PASSWORD.into());
    }
    let hash = password::hash(new).await?;
    let mut tx = pool.begin().await?;
    sessions::delete_all(&mut *tx, &current.user.id).await?;
    set_password(&mut tx, &current.user.id, &hash).await?;
    let token = call
        .create_session(&mut *tx, &current.user.id, true)
        .await?;
    tx.commit().await?;
    call.set_session_cookie(&token, None);
    Ok(Reply::json(
        json!({ "token": token, "user": current.user.json() }),
    ))
}

async fn set_password(
    tx: &mut sqlx::PgConnection,
    user_id: &str,
    hash: &str,
) -> Result<(), Failure> {
    let updated = sqlx::query(
        r#"UPDATE "account" SET "password" = $2, "updatedAt" = now()
           WHERE "userId" = $1 AND "providerId" = 'credential'"#,
    )
    .bind(user_id)
    .bind(hash)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        sqlx::query(
            r#"INSERT INTO "account" ("id","accountId","providerId","userId","password","createdAt","updatedAt")
               VALUES ($1,$2,'credential',$2,$3,now(),now())"#,
        )
        .bind(random_id())
        .bind(user_id)
        .bind(hash)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// The same answer whether or not the email is anyone's. The mail is sent in the background, so
/// that the time taken does not tell either.
pub(super) async fn request_reset(call: &mut Call<'_>, body: &Value) -> Result<Reply, Failure> {
    request::check(
        "body",
        body,
        &[("email", Kind::Email), ("redirectTo", Kind::OptStr)],
    )?;
    let email = request::text(body, "email").unwrap_or_default();
    let pool = &call.shared.pool;
    verification::clean(pool).await?;
    if let Some(user) = User::by_email(pool, email).await? {
        let token = random_id()[..24].to_owned();
        let expires_at = Utc::now() + Duration::seconds(RESET_SECONDS);
        let identifier = format!("reset-password:{token}");
        verification::put(pool, &identifier, &user.id, expires_at).await?;
        let callback = request::text(body, "redirectTo").unwrap_or_default();
        let url = format!(
            "{}/reset-password/{token}?callbackURL={}",
            call.shared.base_url,
            percent_encoding::utf8_percent_encode(callback, crate::auth::cookies::COMPONENT)
        );
        let message = mail::reset_password(&user.name, &user.email, &url);
        let mailer = call.shared.mailer.clone();
        tokio::spawn(async move {
            if let Err(error) = mailer.send(&message).await {
                tracing::error!(%error, "the reset mail was not sent");
            }
        });
    }
    Ok(Reply::json(json!({
        "status": true,
        "message": "If this email exists in our system, check your email for the reset link",
    })))
}

/// `url` relative to `base`, with `name=value` in its query as `searchParams.set` leaves it.
fn with_param(base: &str, url: &str, name: &str, value: &str) -> Option<String> {
    let mut url = Url::parse(base).ok()?.join(url).ok()?;
    let mut pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
    match pairs.iter().position(|(key, _)| key == name) {
        Some(at) => {
            value.clone_into(&mut pairs[at].1);
            let mut index = 0;
            pairs.retain(|(key, _)| {
                index += 1;
                key != name || index - 1 == at
            });
        }
        None => pairs.push((name.to_owned(), value.to_owned())),
    }
    url.query_pairs_mut().clear().extend_pairs(pairs);
    Some(url.into())
}

/// `GET /reset-password/:token`, the link of the mail: sends the browser to the app, with the token
/// if it still works.
pub(super) async fn callback(
    call: &mut Call<'_>,
    token: &str,
    query: Option<&str>,
) -> Result<Reply, Failure> {
    let urls: Vec<_> = form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .filter_map(|(name, value)| (name == "callbackURL").then(|| value.into_owned()))
        .collect();
    let [url] = urls.as_slice() else {
        let got = if urls.is_empty() {
            "undefined"
        } else {
            "array"
        };
        return Err(validation(format!(
            "[query.callbackURL] Invalid input: expected string, received {got}"
        )));
    };
    if !url.is_empty() && !call.shared.origins.allows_redirect(url) {
        return Err(codes::INVALID_CALLBACK_URL.into());
    }
    let base = &call.shared.base_url;
    let token = percent_encoding::percent_decode_str(token).decode_utf8_lossy();
    let identifier = format!("reset-password:{token}");
    let alive = !url.is_empty()
        && verification::find(&call.shared.pool, &identifier)
            .await?
            .is_some();
    let location = if alive {
        with_param(base, url, "token", &token)
    } else if url.is_empty() {
        Some(format!("{base}/error?error=INVALID_TOKEN"))
    } else {
        with_param(base, url, "error", "INVALID_TOKEN")
    };
    Ok(Reply::redirect(location.ok_or(codes::INVALID_TOKEN)?))
}

/// Spends the token of a reset mail: the new password, and every session ends.
pub(super) async fn reset(
    call: &mut Call<'_>,
    body: &Value,
    query: Option<&str>,
) -> Result<Reply, Failure> {
    request::check(
        "body",
        body,
        &[("newPassword", Kind::Str), ("token", Kind::OptStr)],
    )?;
    let from_query = form_urlencoded::parse(query.unwrap_or_default().as_bytes())
        .find_map(|(name, value)| (name == "token").then(|| value.into_owned()));
    let token = request::text(body, "token")
        .filter(|token| !token.is_empty())
        .map(str::to_owned)
        .or(from_query)
        .filter(|token| !token.is_empty())
        .ok_or(codes::INVALID_TOKEN)?;
    let new = request::text(body, "newPassword").unwrap_or_default();
    check_length(new)?;
    let pool = &call.shared.pool;
    let identifier = format!("reset-password:{token}");
    let (user_id, _) = verification::find(pool, &identifier)
        .await?
        .ok_or(codes::INVALID_TOKEN)?;
    User::by_id(pool, &user_id)
        .await?
        .ok_or(codes::USER_NOT_FOUND)?;
    let hash = password::hash(new).await?;
    let mut tx = pool.begin().await?;
    // Of two requests with one token, only one finds the row.
    if verification::consume(&mut *tx, &identifier)
        .await?
        .is_none()
    {
        return Err(codes::INVALID_TOKEN.into());
    }
    sessions::delete_all(&mut *tx, &user_id).await?;
    set_password(&mut tx, &user_id, &hash).await?;
    tx.commit().await?;
    Ok(Reply::json(json!({ "status": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_token_joins_the_query_of_the_callback() {
        let base = "https://app.test/api/auth";
        for (url, expected) in [
            ("/r", "https://app.test/r?token=t"),
            (
                "https://app.test/r?a=1&token=old#x",
                "https://app.test/r?a=1&token=t#x",
            ),
        ] {
            assert_eq!(
                with_param(base, url, "token", "t").as_deref(),
                Some(expected)
            );
        }
    }
}
