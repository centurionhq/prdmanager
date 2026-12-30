//! The export and preview routes, the `export` lane and the preview listener against a real Postgres;
//! see `tests/auth.rs` for the variables: `cargo test --test exports -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use std::{net::SocketAddr, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use prdm_server::{
    auth::{issue_csrf, session_cookie_name},
    config::Config,
};
use reqwest::Client;
use serde_json::{json, Value};
use sha2::Sha256;

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const DESIGN: &str = "00000000-0000-4000-8000-0000000000d1";
const PAGE: &str =
    "<!DOCTYPE html><html><head><title>t</title></head><body><p>Hola</p><script>x()</script></body></html>";

fn seed() -> String {
    format!(
        r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES
  ('dev', 'Ana', 'a@example.test', now(), now()), ('see', 'Vi', 'v@example.test', now(), now());
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  SELECT id, 'token-' || id, id, now() + interval '1 day', now(), now() FROM "user";
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
  VALUES ('m1', 'o1', 'dev', 'member', now()), ('m2', 'o1', 'see', 'member', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id)
  VALUES ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001');
INSERT INTO project_members (project_id, user_id, org_id, role) VALUES
  ('00000000-0000-0000-0000-000000000001', 'dev', 'o1', 'developer'),
  ('00000000-0000-0000-0000-000000000001', 'see', 'o1', 'viewer');
INSERT INTO design_projects (id, org_id, project_id, title, kind, created_by, revision)
  VALUES ('{DESIGN}', 'o1', '00000000-0000-0000-0000-000000000001', 'Mi diseño', 'web_prototype', 'dev', 1);
INSERT INTO design_files (org_id, design_id, path, version, content, bytes)
  VALUES ('o1', '{DESIGN}', 'index.html', 1, '{PAGE}', {bytes});
INSERT INTO design_file_versions (org_id, design_id, path, version, content, bytes, created_by)
  VALUES ('o1', '{DESIGN}', 'index.html', 1, '{PAGE}', {bytes}, 'dev');
INSERT INTO design_revisions (org_id, design_id, number, files, origin, summary, created_by)
  VALUES ('o1', '{DESIGN}', 1, '[{{"path":"index.html","version":1,"bytes":{bytes}}}]', 'manual', 's', 'dev');
"#,
        bytes = PAGE.len()
    )
}

fn free_port() -> SocketAddr {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
}

async fn read(response: reqwest::Response) -> Value {
    serde_json::from_str(&response.text().await.unwrap()).unwrap()
}

struct Caller {
    client: Client,
    base: String,
}

impl Caller {
    async fn call(&self, user: &str, path: &str, body: Option<Value>) -> reqwest::Response {
        let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
        mac.update(format!("token-{user}").as_bytes());
        let signature = STANDARD.encode(mac.finalize().into_bytes());
        let name = session_cookie_name(None, "http://localhost");
        let csrf = issue_csrf(&axum::http::HeaderMap::new(), false);
        let secret = csrf.set_cookie.unwrap();
        let secret = secret.split(';').next().unwrap();
        let cookie = format!("{name}=token-{user}.{signature}; {secret}");
        let url = format!("{}{path}", self.base);
        let request = match body {
            Some(body) => self
                .client
                .post(url)
                .header("content-type", "application/json")
                .body(body.to_string()),
            None => self.client.get(url),
        };
        request
            .header("cookie", cookie)
            .header("x-csrf-token", csrf.token)
            .header("sec-fetch-site", "same-origin")
            .send()
            .await
            .unwrap()
    }

    async fn finished(&self, job: &str) -> Value {
        for _ in 0..100 {
            let found = read(self.call("dev", &format!("/exports/{job}"), None).await).await;
            let status = found["export"]["status"].as_str().unwrap();
            if status != "queued" && status != "running" {
                return found["export"].clone();
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("the job did not finish");
    }
}

#[tokio::test]
// One walk through the whole of it, against one database.
#[allow(clippy::too_many_lines)]
#[ignore = "needs Postgres"]
async fn an_export_is_asked_run_and_downloaded_and_a_preview_is_served() {
    let (pool, database) = postgres::database_with_url(&seed()).await;
    let preview = free_port();
    let origin = format!("http://{preview}");
    let config = Config::from_vars(|name| match name {
        "DATABASE_URL" => Some(database.clone()),
        "BETTER_AUTH_SECRET" => Some(SECRET.into()),
        "PRDM_PUBLIC_URL" => Some("http://localhost".into()),
        "FALKORDB_PASSWORD" => Some("unused".into()),
        "PRDM_PREVIEW_URL" => Some(origin.clone()),
        "PRDM_GATEWAY_EXPORTS" => Some("1".into()),
        "PRDM_GATEWAY_PREVIEW_LISTEN" => Some(preview.to_string()),
        "PRDM_RUST_JOB_LANES" => Some("export".into()),
        "PRDM_RENDERER" => Some("off".into()),
        _ => None,
    })
    .unwrap();
    prdm_server::startup(&config).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(prdm_server::serve(
        listener,
        prdm_server::app(&config),
        prdm_server::HEADER_READ_TIMEOUT,
    ));
    let caller = Caller {
        client: Client::new(),
        base: format!("http://{address}/api/app/organizations/one/projects/p/designs/{DESIGN}"),
    };

    let listed = read(caller.call("see", "/exports", None).await).await;
    assert_eq!(listed["exports"], json!([]));
    let reason = |format: &str| {
        listed["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["format"] == format)
            .unwrap()["reason"]
            .clone()
    };
    assert_eq!(reason("zip"), Value::Null);
    assert_eq!(reason("png"), "isolation_unavailable");
    assert_eq!(reason("webm"), "needs_edit");
    assert_eq!(reason("pptx"), "not_a_deck");
    assert_eq!(reason("markdown"), "no_document");

    let status = |user: &'static str, body: Value| {
        let caller = &caller;
        async move {
            caller
                .call(user, "/exports", Some(body))
                .await
                .status()
                .as_u16()
        }
    };
    assert_eq!(status("see", json!({ "format": "webm" })).await, 403);
    assert_eq!(status("dev", json!({ "format": "png" })).await, 409);
    assert_eq!(
        status("dev", json!({ "format": "zip", "screen": "index.html" })).await,
        400
    );

    let made = caller
        .call("dev", "/exports", Some(json!({ "format": "zip" })))
        .await;
    assert_eq!(made.status(), 202);
    let made = read(made).await;
    let job = made["export"]["id"].as_str().unwrap().to_owned();
    let done = caller.finished(&job).await;
    assert_eq!(done["status"], "succeeded", "{done}");
    assert_eq!(done["fileName"], "mi-diseno.zip");

    let file = caller
        .call("see", &format!("/exports/{job}/download"), None)
        .await;
    assert_eq!(file.status(), 200);
    assert_eq!(
        file.headers()["content-security-policy"],
        "sandbox; default-src 'none'"
    );
    assert!(file.bytes().await.unwrap().starts_with(b"PK"));
    assert_eq!(caller.call("see", "/handoff", None).await.status(), 200);

    // The organization keeps as much as it may: the next file does not fit.
    let mut tx = prdm_server::store::tenant(&pool, "o1").await.unwrap();
    let other: String = sqlx::query_scalar(
        "INSERT INTO agent_jobs (org_id, design_id, request, requested_by, max_attempts, kind, status) \
         VALUES ('o1', $1::uuid, '{\"format\":\"zip\"}', 'dev', 1, 'export', 'succeeded') RETURNING id::text",
    )
    .bind(DESIGN)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO design_exports (org_id, design_id, job_id, format, file_name, media_type, bytes, content, notes, requested_by, expires_at) \
         VALUES ('o1', $1::uuid, $2::uuid, 'zip', 'a.zip', 'application/zip', 209715200, '', '[]', 'dev', now() + interval '1 hour')",
    )
    .bind(DESIGN)
    .bind(&other)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let again = read(
        caller
            .call("dev", &format!("/exports/{job}/retry"), Some(json!({})))
            .await,
    )
    .await;
    let failed = caller
        .finished(again["export"]["id"].as_str().unwrap())
        .await;
    assert_eq!(failed["errorCode"], "export_quota", "{failed}");

    let signed = read(caller.call("see", "/preview", Some(json!({}))).await).await;
    let url = signed["url"].as_str().unwrap();
    assert!(url.starts_with(&format!("{origin}/d/")), "{url}");
    let screen = caller.client.get(url).send().await.unwrap();
    assert_eq!(screen.status(), 200);
    let csp = screen.headers()["content-security-policy"]
        .to_str()
        .unwrap()
        .to_owned();
    assert!(csp.ends_with("frame-ancestors http://localhost"), "{csp}");
    let html = screen.text().await.unwrap();
    assert!(html.contains("<p>Hola</p>") && html.contains("<script nonce="));
    assert!(!html.contains("x()"));
    let tampered = url.replacen("/d/", "/d/A", 1);
    assert_eq!(
        caller.client.get(tampered).send().await.unwrap().status(),
        404
    );
}
