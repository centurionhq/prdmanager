//! What Node makes, Rust takes, and the other way round: passwords, cookies, session rows, CSRF, mail
//! and revocations, against the installed better-auth (`support/auth_oracle.ts`). Needs `npm ci`, a
//! throwaway Postgres (top of `tests/auth.rs`) and `cargo test --test auth_shared -- --ignored`.

#![allow(clippy::needless_pass_by_value)] // a test driver

#[path = "support/postgres.rs"]
mod postgres;

use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    time::Duration,
};

use prdm_server::auth::{
    mail, password,
    sessions::{self, Client},
    Cookie, CookieMode, Cookies,
};
use serde_json::{json, Value};
use sqlx::PgPool;

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const PASSWORD: &str = "correct horse battery";

struct Node {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Node {
    fn start(database_url: &str) -> Self {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        let mut child = Command::new("node")
            .args(["--import", "tsx", "--conditions=@prdm/source"])
            .arg(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/support/auth_oracle.ts"
            ))
            .args([database_url, SECRET])
            .current_dir(root)
            .env_remove("NODE_ENV")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("node is on the PATH");
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let mut node = Self {
            child,
            input,
            output,
        };
        assert_eq!(node.read()["ready"], true);
        node
    }

    /// The next answer; anything else Node prints is passed through.
    fn read(&mut self) -> Value {
        loop {
            let mut line = String::new();
            assert!(self.output.read_line(&mut line).unwrap() > 0, "node exited");
            match serde_json::from_str(&line) {
                Ok(value @ Value::Object(_)) if value.get("level").is_none() => return value,
                _ => eprint!("node: {line}"),
            }
        }
    }

    fn call(&mut self, op: &str, args: Value) -> Value {
        writeln!(self.input, "{}", json!({ "op": op, "args": args })).unwrap();
        let mut answer = self.read();
        assert!(answer.get("error").is_none(), "{op}: {}", answer["error"]);
        answer["ok"].take()
    }

    fn sign_in(&mut self, email: &str, remember: bool) -> Value {
        let body = json!({ "email": email, "password": PASSWORD, "rememberMe": remember });
        self.call("auth", json!({ "path": "/sign-in/email", "body": body }))
    }

    fn get_session(&mut self, cookie: &str) -> Value {
        let headers = json!({ "cookie": cookie });
        self.call(
            "auth",
            json!({ "method": "GET", "path": "/get-session", "headers": headers }),
        )
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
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

async fn passwords(node: &mut Node) {
    for typed in [
        PASSWORD,
        "contraseña-ñandú 🔐 : x",
        "Ame\u{301}lie ﬁnal ＡＢＣ１２３",
    ] {
        let theirs = node.call("hash", json!({ "password": typed }));
        let theirs = theirs.as_str().unwrap();
        assert!(
            password::verify(Some(theirs), typed).await.unwrap(),
            "{typed}"
        );
        assert!(!password::verify(Some(theirs), "another password")
            .await
            .unwrap());
        let ours = password::hash(typed).await.unwrap();
        let answer = node.call("verify", json!({ "hash": ours, "password": typed }));
        assert_eq!(answer, true, "{typed}");
    }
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

async fn session_cookies(node: &mut Node, pool: &PgPool, user: &str) {
    let cookies = Cookies::new(SECRET, CookieMode::Http);
    // Node signs in; Rust reads its cookie, and writes the same lines.
    for remember in [true, false] {
        let signed = node.sign_in("Node@Example.Test", remember);
        let token = signed["body"]["token"].as_str().unwrap();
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
    let token = sessions::create(pool, user, true, Client::default())
        .await
        .unwrap();
    let cookie = jar(&cookies.signed_in(&token, true));
    assert_eq!(node.get_session(&cookie)["body"]["user"]["id"], user);
    // Signing out writes the same lines too.
    let out = node.call(
        "auth",
        json!({ "path": "/sign-out", "headers": { "cookie": cookie } }),
    );
    assert_eq!(out["setCookie"], json!(cookies.signed_out()));
}

async fn renewal(node: &mut Node, pool: &PgPool, user: &str) {
    let cookies = Cookies::new(SECRET, CookieMode::Http);
    let day = 86_400.0;
    for (left, renews) in [(7.0 * day - 3600.0, false), (6.0 * day - 60.0, true)] {
        let (theirs, ours) = (
            sessions::create(pool, user, true, Client::default())
                .await
                .unwrap(),
            sessions::create(pool, user, true, Client::default())
                .await
                .unwrap(),
        );
        expire_in(pool, &theirs, left).await;
        expire_in(pool, &ours, left).await;
        // Outside `/api/auth/*` neither side renews.
        let cookie = jar(&cookies.signed_in(&theirs, true));
        node.call("readSession", json!({ "cookie": cookie }));
        let answer = node.get_session(&cookie);
        let live = sessions::renew(pool, &ours, false).await.unwrap().unwrap();
        assert_eq!(live.renewed, renews, "{left}");
        let lines = answer["setCookie"].as_array().unwrap();
        assert_eq!(!lines.is_empty(), renews, "{answer}");
        if renews {
            assert_eq!(answer["setCookie"], json!(cookies.signed_in(&theirs, true)));
        }
    }
    // Never renewed with `dont_remember`; expired, it is gone for both.
    let token = sessions::create(pool, user, false, Client::default())
        .await
        .unwrap();
    assert!(
        !sessions::renew(pool, &token, true)
            .await
            .unwrap()
            .unwrap()
            .renewed
    );
    expire_in(pool, &token, -1.0).await;
    assert!(sessions::renew(pool, &token, true).await.unwrap().is_none());
}

async fn revocations(node: &mut Node, pool: &PgPool, user: &str) {
    let token = sessions::create(pool, user, true, Client::default())
        .await
        .unwrap();
    sessions::delete(pool, &token).await.unwrap();
    let cookies = Cookies::new(SECRET, CookieMode::Http);
    let cookie = jar(&cookies.signed_in(&token, true));
    assert_eq!(node.get_session(&cookie)["body"], Value::Null);
    sessions::create(pool, user, true, Client::default())
        .await
        .unwrap();
    assert!(sessions::delete_all(pool, user).await.unwrap() >= 1);
    for _ in 0..100 {
        if node
            .call("revoked", json!({}))
            .as_array()
            .unwrap()
            .contains(&json!(user))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("Node's listener never heard of the revocation");
}

fn cookie_names(node: &mut Node) {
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
        assert_eq!(
            node.call("cookieNames", json!({ "mode": name })),
            json!(ours)
        );
    }
}

fn csrf(node: &mut Node) {
    let theirs = node.call("csrfIssue", json!({}));
    let issued = prdm_server::auth::issue_csrf(&axum::http::HeaderMap::new(), false);
    let line = issued.set_cookie.unwrap();
    let shape = |line: &str| line.split_once(';').unwrap().1.to_owned();
    assert_eq!(shape(theirs["setCookie"].as_str().unwrap()), shape(&line));
    let cookie = jar(&[line]);
    let status = node.call(
        "csrfCheck",
        json!({ "cookie": cookie, "token": issued.token }),
    );
    assert_eq!(status, 200);
}

fn mails(node: &mut Node, org: &str, inviter: &str) {
    let name = "Ana <b>&\"'\r\nBcc: x@y.test ";
    let url = "http://localhost:4601/api/auth/reset-password/abc?callbackURL=%2F&a='b'";
    let theirs = node.call(
        "resetMail",
        json!({ "userName": name, "userEmail": "a@example.test", "url": url }),
    );
    assert_eq!(
        theirs,
        json!(mail::reset_password(name, "a@example.test", url))
    );
    let sent = node.call(
        "inviteMail",
        json!({ "orgId": org, "orgName": name, "email": "New@Example.test", "inviterId": inviter }),
    );
    let text = sent["message"]["text"].as_str().unwrap();
    let link = text.split_once("invitation: ").unwrap().1;
    assert_eq!(
        sent["message"],
        json!(mail::invitation("New@Example.test", name, link))
    );
}

#[tokio::test]
#[ignore = "needs npm ci and a throwaway Postgres, see the top of this file"]
async fn rust_and_better_auth_take_what_the_other_makes() {
    let (pool, url) = postgres::database_with_url(
        r#"INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now())"#,
    )
    .await;
    let mut node = Node::start(&url);
    let user = node.call(
        "signUp",
        json!({ "email": "node@example.test", "password": PASSWORD, "name": "Node" }),
    );
    let user = user["id"].as_str().unwrap().to_owned();

    passwords(&mut node).await;
    session_cookies(&mut node, &pool, &user).await;
    renewal(&mut node, &pool, &user).await;
    revocations(&mut node, &pool, &user).await;
    cookie_names(&mut node);
    csrf(&mut node);
    mails(&mut node, "o1", &user);
}
