//! The language stored in the account; see the top of `tests/auth.rs` for how to run it:
//! `cargo test --test profile_locale -- --ignored`.

mod support;

#[path = "support/postgres.rs"]
mod postgres;

use std::net::SocketAddr;

use axum::http::HeaderMap;
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use prdm_server::{
    auth::{issue_csrf, session_cookie_name},
    config::Config,
};
use serde_json::{json, Value};
use sha2::Sha256;

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const URL: &str = "http://app.example.test";
const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt")
  VALUES ('u1', 'Ana', 'ana@example.test', now(), now());
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  VALUES ('s1', 'token-u1', 'u1', now() + interval '1 day', now(), now());
"#;

fn cookie() -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(b"token-u1");
    let signature = STANDARD.encode(mac.finalize().into_bytes());
    format!("{}=token-u1.{signature}", session_cookie_name(None, URL))
}

async fn server(database_url: &str) -> SocketAddr {
    let config = Config::from_vars(|name| {
        Some(
            match name {
                "PRDM_GATEWAY_AUTH" | "SMTP_PORT" => "1",
                "DATABASE_URL" => database_url,
                "BETTER_AUTH_SECRET" => SECRET,
                "PRDM_PUBLIC_URL" => URL,
                "FALKORDB_PASSWORD" => "x",
                "SMTP_HOST" => "127.0.0.1",
                "SMTP_FROM" => "prdm <no-reply@example.test>",
                _ => return None,
            }
            .to_owned(),
        )
    })
    .unwrap();
    support::serve(prdm_server::app(&config)).await
}

/// The status and the body of a request, signed in unless `cookie` is empty. A write carries what the
/// CSRF check asks of the page.
async fn call(address: SocketAddr, path: &str, cookie: &str, body: Option<Value>) -> (u16, Value) {
    let client = reqwest::Client::new();
    let url = format!("http://{address}{path}");
    let mut cookies = cookie.to_owned();
    let request = match &body {
        Some(body) => {
            let csrf = issue_csrf(&HeaderMap::new(), false);
            let line = csrf.set_cookie.unwrap();
            cookies = format!("{cookies}; {}", line.split(';').next().unwrap());
            client
                .post(url)
                .header("content-type", "application/json")
                .header("sec-fetch-site", "same-origin")
                .header("x-csrf-token", csrf.token)
                .body(body.to_string())
        }
        None => client.get(url),
    };
    let answer = request
        .header("host", "app.example.test")
        .header("cookie", cookies)
        .send()
        .await
        .unwrap();
    let status = answer.status().as_u16();
    let text = answer.text().await.unwrap();
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of tests/auth.rs"]
async fn the_language_is_stored_in_the_account() {
    let (pool, url) = postgres::database_with_url(SEED).await;
    let address = server(&url).await;
    let session = cookie();
    let read = || call(address, "/api/app/profile", &session, None);
    let write = |body| call(address, "/api/app/profile/locale", &session, Some(body));

    let (status, profile) = read().await;
    assert_eq!(
        (status, &profile["locale"]),
        (200, &Value::Null),
        "{profile}"
    );
    assert!(profile.as_object().unwrap().contains_key("locale"));

    // The second write replaces the first.
    for locale in ["zh", "es"] {
        let answer = write(json!({ "locale": locale })).await;
        assert_eq!(answer, (200, json!({ "locale": locale })));
        assert_eq!(read().await.1["locale"], locale);
    }

    for body in [
        json!({ "locale": "fr" }),
        json!({ "locale": "EN" }),
        json!({ "locale": null }),
        json!({}),
        json!("es"),
    ] {
        assert_eq!(write(body.clone()).await.0, 400, "{body}");
    }
    assert_eq!(read().await.1["locale"], "es");

    let unsigned = call(
        address,
        "/api/app/profile/locale",
        "",
        Some(json!({ "locale": "en" })),
    )
    .await;
    assert_eq!(unsigned.0, 401);

    let forged = reqwest::Client::new()
        .post(format!("http://{address}/api/app/profile/locale"))
        .header("cookie", &session)
        .header("content-type", "application/json")
        .body(r#"{"locale":"en"}"#)
        .send()
        .await
        .unwrap();
    assert_eq!(forged.status().as_u16(), 403);

    // The database refuses it too.
    let refused = sqlx::query("UPDATE user_locale SET locale = 'fr'")
        .execute(&pool)
        .await;
    assert!(refused.is_err());
}
