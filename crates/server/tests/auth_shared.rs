//! What better-auth made in Node, recorded in `fixtures/auth.json` before it was deleted (WO-1367), Rust still takes:
//! the stored passwords, the cookies browsers hold, their names, the mails. Then the life of the session rows. Needs
//! a throwaway Postgres (top of `tests/auth.rs`) and `cargo test --test auth_shared -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use prdm_server::auth::{
    mail, password,
    sessions::{self, Client},
    Cookie, CookieMode, Cookies,
};
use serde_json::{json, Value};
use sqlx::PgPool;

const SECRET: &str = "test-secret-test-secret-test-secret-0001";

fn recorded() -> Value {
    serde_json::from_str(include_str!("fixtures/auth.json")).unwrap()
}

/// The `name=value` pairs of some `Set-Cookie` lines, as a `Cookie` header.
fn jar(lines: &[String]) -> String {
    let pairs: Vec<&str> = lines.iter().filter_map(|l| l.split(';').next()).collect();
    pairs.join("; ")
}

fn headers(cookie: &str) -> axum::http::HeaderMap {
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(axum::http::header::COOKIE, cookie.parse().unwrap());
    headers
}

async fn expire_in(pool: &PgPool, token: &str, seconds: f64) {
    sqlx::query(
        r#"UPDATE "session" SET "expiresAt" = now() + make_interval(secs => $2) WHERE "token" = $1"#,
    )
    .bind(token)
    .bind(seconds)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn the_passwords_stored_by_better_auth_still_verify() {
    let node = recorded();
    for (typed, theirs) in node["hashes"].as_object().unwrap() {
        let theirs = theirs.as_str().unwrap();
        assert!(
            password::verify(Some(theirs), typed).await.unwrap(),
            "{typed}"
        );
        assert!(!password::verify(Some(theirs), "another password")
            .await
            .unwrap());
    }
}

#[test]
fn cookies_and_mails_are_the_ones_better_auth_wrote() {
    let node = recorded();
    let cookies = Cookies::new(SECRET, CookieMode::Http);
    for signed in node["signedIn"].as_array().unwrap() {
        let (token, remember) = (
            signed["token"].as_str().unwrap(),
            signed["remember"].as_bool().unwrap(),
        );
        let lines = cookies.signed_in(token, remember);
        assert_eq!(signed["setCookie"], json!(lines), "{signed}");
        let seen = headers(&jar(&lines));
        let read = cookies.read(&seen, Cookie::SessionToken);
        assert_eq!(read.as_deref(), Some(token));
        assert_eq!(
            cookies.read(&seen, Cookie::DontRemember).is_some(),
            !remember
        );
    }
    assert_eq!(node["signedOut"], json!(cookies.signed_out()));

    for (mode, name) in [
        (CookieMode::Http, "http"),
        (CookieMode::Production, "production"),
    ] {
        let cookies = Cookies::new(SECRET, mode);
        let ours = [
            Cookie::SessionToken,
            Cookie::SessionData,
            Cookie::DontRemember,
            Cookie::TwoFactor,
            Cookie::TrustDevice,
        ]
        .map(|cookie| cookies.name(cookie));
        assert_eq!(node["cookieNames"][name], json!(ours));
    }

    // Verifying a token of `@fastify/csrf` is in `auth/csrf.rs`.
    let issued = prdm_server::auth::issue_csrf(&axum::http::HeaderMap::new(), false);
    let shape = |line: &str| line.split_once(';').unwrap().1.to_owned();
    assert_eq!(
        shape(node["csrfCookie"].as_str().unwrap()),
        shape(&issued.set_cookie.unwrap())
    );

    let reset = &node["resetMail"];
    let argument = |name: &str| reset["args"][name].as_str().unwrap();
    assert_eq!(
        reset["message"],
        json!(mail::reset_password(
            argument("userName"),
            argument("userEmail"),
            argument("url")
        ))
    );
    let invite = &node["inviteMail"];
    let text = invite["message"]["text"].as_str().unwrap();
    let link = text.split_once("invitation: ").unwrap().1;
    assert_eq!(
        invite["message"],
        json!(mail::invitation(
            invite["email"].as_str().unwrap(),
            invite["orgName"].as_str().unwrap(),
            link
        ))
    );
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn a_session_is_renewed_after_a_day_and_gone_once_expired() {
    let pool = postgres::database(
        r#"INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ('u1', 'Ana', 'ana@example.test', true, now(), now())"#,
    )
    .await;
    let day = 86_400.0;
    for (left, renews) in [(7.0 * day - 3600.0, false), (6.0 * day - 60.0, true)] {
        let token = sessions::create(&pool, "u1", true, Client::default())
            .await
            .unwrap();
        expire_in(&pool, &token, left).await;
        let live = sessions::renew(&pool, &token, false)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(live.renewed, renews, "{left}");
    }
    // Never renewed with `dont_remember`; expired, it is gone.
    let token = sessions::create(&pool, "u1", false, Client::default())
        .await
        .unwrap();
    assert!(
        !sessions::renew(&pool, &token, true)
            .await
            .unwrap()
            .unwrap()
            .renewed
    );
    expire_in(&pool, &token, -1.0).await;
    assert!(sessions::renew(&pool, &token, true)
        .await
        .unwrap()
        .is_none());
}
