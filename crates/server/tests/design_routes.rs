//! The design routes of the gateway against a real Postgres. What the first story leaves behind is compared with
//! `fixtures/design.json`: what Node read of the same writes, recorded before it was deleted (WO-1367). Needs a
//! throwaway Postgres (top of `tests/auth.rs`) and `cargo test --test design_routes -- --ignored`.

mod support;

#[path = "support/postgres.rs"]
mod postgres;

use std::{net::SocketAddr, sync::Arc};

use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use prdm_server::{
    auth::{issue_csrf, session_cookie_name},
    design::{Author, DesignStore, NativeScreens, NewDesign, Origin},
};
use reqwest::Method;
use serde_json::{json, Value};
use sha2::Sha256;
use uuid::Uuid;

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const PROJECT: Uuid = Uuid::from_u128(1);
const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt")
  VALUES ('u', 'Ana', 'u@example.test', now(), now()), ('v', 'Vero', 'v@example.test', now(), now());
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  SELECT id, 'token-' || id, id, now() + interval '1 day', now(), now() FROM "user";
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES
  ('m1', 'o1', 'u', 'owner', now()), ('m2', 'o1', 'v', 'member', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001');
INSERT INTO project_members (project_id, user_id, org_id, role)
  VALUES ('00000000-0000-0000-0000-000000000001', 'v', 'o1', 'viewer');
INSERT INTO api_tokens (org_id, kind, user_id, name, prefix, secret_hash, scopes, expires_at, created_by)
  VALUES ('o1', 'personal', 'u', 'mcp', 'mcp', encode(sha256(convert_to(rpad('mcp', 32, '-'), 'UTF8')), 'hex'),
          ARRAY['mcp:read', 'mcp:write'], now() + interval '1 day', 'u');
INSERT INTO documents (id, org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state,
                       published_version_id)
  VALUES ('00000000-0000-0000-0000-0000000000d1', 'o1', '00000000-0000-0000-0000-000000000001', 'PRD-001',
          'PRD', 'Doc', 'docs/PRD-001.md', 'collab', 'published', '00000000-0000-0000-0000-0000000000f1');
INSERT INTO document_versions (id, org_id, document_id, version_no, reason, rendered_markdown, content_hash)
  VALUES ('00000000-0000-0000-0000-0000000000f1', 'o1', '00000000-0000-0000-0000-0000000000d1', 1,
          'published', '', 'h');
"#;

const STYLE: &str = ":root { --accent: #336699; }\n.a { color: var(--accent) }\n";
const SCREEN: &str = concat!(
    "<!doctype html>\n<html><head><link rel=\"stylesheet\" href=\"s.css\"></head>\n",
    "<body data-cn-id=\"body\">\n<h1 data-cn-id=\"title\">Hola</h1>\n",
    "<p class=\"a\" data-cn-id=\"text\">Texto &amp; más</p>\n</body></html>\n",
);

struct Client {
    gateway: SocketAddr,
    user: &'static str,
}

impl Client {
    async fn send(&self, method: Method, path: &str, body: Option<Value>) -> (u16, Value) {
        let token = format!("token-{}", self.user);
        let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
        mac.update(token.as_bytes());
        let signature = STANDARD.encode(mac.finalize().into_bytes());
        let name = session_cookie_name(None, "http://localhost");
        let csrf = issue_csrf(&axum::http::HeaderMap::new(), false);
        let secret = csrf.set_cookie.unwrap();
        let secret = secret.split(';').next().unwrap();
        let url = format!(
            "http://{}/api/app/organizations/one/projects/p/{path}",
            self.gateway
        );
        let mut request = reqwest::Client::new()
            .request(method, url)
            .header("cookie", format!("{name}={token}.{signature}; {secret}"))
            .header("x-csrf-token", csrf.token)
            .header("sec-fetch-site", "same-origin");
        if let Some(body) = body {
            request = request
                .header("content-type", "application/json")
                .body(body.to_string());
        }
        let response = request.send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        let body = serde_json::from_str(&text).unwrap_or(Value::String(text));
        (status, body)
    }

    async fn get(&self, path: &str) -> (u16, Value) {
        self.send(Method::GET, path, None).await
    }

    async fn post(&self, path: &str, body: Value) -> (u16, Value) {
        self.send(Method::POST, path, Some(body)).await
    }
}

async fn gateway(database: &str, design: bool) -> SocketAddr {
    let config = prdm_server::config::Config::from_vars(|name| {
        Some(match name {
            "DATABASE_URL" => database.to_owned(),
            "BETTER_AUTH_SECRET" => SECRET.into(),
            "PRDM_PUBLIC_URL" => "http://localhost".into(),
            "FALKORDB_PASSWORD" => "unused".into(),
            "PRDM_GATEWAY_DESIGN" if design => "1".into(),
            _ => return None,
        })
    })
    .unwrap();
    support::serve(prdm_server::app(&config)).await
}

async fn design(store: &DesignStore, kind: &str, files: &[(&str, &str)]) -> Uuid {
    let id = store
        .create(NewDesign::new(PROJECT, "T", kind, "u"))
        .await
        .unwrap();
    let author = Author::new("u", Origin::Agent, "lo que se pidió");
    store.replace_files(id, files, &author).await.unwrap();
    id
}

/// One `tools/call`: the data inside the fence of its answer, or the `{error, message}` of a refusal.
async fn tool(gateway: SocketAddr, name: &str, arguments: Value) -> Value {
    let call = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": { "name": name, "arguments": arguments } });
    let secret = format!("{:-<32}", "mcp");
    let answer = reqwest::Client::new()
        .post(format!("http://{gateway}/mcp/prj_0000000000000001"))
        .bearer_auth(format!("prdm_pat_000000000000000068.{secret}"))
        .header("accept", "application/json, text/event-stream")
        .header("content-type", "application/json")
        .body(call.to_string())
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let data = answer.lines().find_map(|line| line.strip_prefix("data: {"));
    let message = data.map_or_else(|| answer.clone(), |rest| format!("{{{rest}"));
    let message: Value = serde_json::from_str(&message).unwrap_or_else(|_| panic!("{answer}"));
    let text = message["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_else(|| panic!("{answer}"));
    if message["result"]["isError"] == true {
        return serde_json::from_str(text).unwrap();
    }
    serde_json::from_str(text.lines().nth(2).unwrap()).unwrap()
}

/// The ids and the times are of each run.
fn stable(value: &Value) -> Value {
    let random = regex::Regex::new(
        r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z",
    )
    .unwrap();
    serde_json::from_str(&random.replace_all(&value.to_string(), "*")).unwrap()
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
#[allow(clippy::too_many_lines)] // one story, told in order
async fn what_the_gateway_writes_reads_as_it_did_in_node() {
    let (pool, database) = postgres::database_with_url(SEED).await;
    let off = gateway(&database, false).await;
    let gateway = gateway(&database, true).await;
    let ana = Client { gateway, user: "u" };
    let vero = Client { gateway, user: "v" };
    let store = DesignStore::new(pool, "o1", Arc::new(NativeScreens));
    let files = [("index.html", SCREEN), ("s.css", STYLE)];
    let id = design(&store, "web_prototype", &files).await;
    let at = |rest: &str| format!("designs/{id}/{rest}");

    let flag_off = Client {
        gateway: off,
        user: "u",
    };
    let undo = json!({ "expectedRevision": 1 });
    assert_eq!(flag_off.post(&at("undo"), undo).await.0, 404);
    let (status, file) = ana.get(&at("file?path=index.html")).await;
    assert_eq!((status, &file["file"]["version"]), (200, &json!(1)));

    let edit = |operation: Value, version: i32| json!({ "path": "index.html", "expectedVersion": version, "operations": [operation] });
    let set_text =
        |element: &str, value: &str| json!({ "kind": "set-text", "id": element, "value": value });
    assert_eq!(
        vero.post(&at("edit"), edit(set_text("text", "x"), 1))
            .await
            .0,
        403
    );
    let lock = json!({ "path": "index.html", "elementId": "title" });
    let (status, locked) = ana.post(&at("locks"), lock).await;
    assert_eq!(
        (status, &locked["lock"]["lockedByName"]),
        (200, &json!("Ana"))
    );

    let edits = [
        set_text("text", "nuevo <texto>"),
        set_text("title", "prohibido"),
        json!({ "kind": "set-link", "id": "text", "href": "https://x.test" }),
        json!({ "kind": "set-style", "id": "text", "styles": { "color": "red" } }),
        json!({ "kind": "set-block", "id": "text", "block": "h2" }),
    ];
    let mut version = 1;
    let mut applied = Vec::new();
    for operation in &edits {
        let answer = ana
            .post(&at("edit"), edit(operation.clone(), version))
            .await;
        if answer.0 == 200 {
            version += 1;
            assert_eq!(answer.1["file"]["version"], version);
        }
        applied.push(answer.0 == 200);
    }
    assert_eq!(applied, [true, false, false, true, true]);

    let comment = |element: &str| json!({ "path": "index.html", "anchor": { "type": "element", "elementId": element }, "body": " mirar " });
    let (status, made) = ana.post(&at("comments"), comment("text")).await;
    assert_eq!(
        (status, &made["comment"]["anchorState"]),
        (200, &json!("current"))
    );
    assert_eq!(ana.post(&at("comments"), comment("nope")).await.0, 400);
    assert_eq!(vero.post(&at("comments"), comment("text")).await.0, 403);
    let comment_id = made["comment"]["id"].as_str().unwrap().to_owned();
    let patched = ana
        .send(
            Method::PATCH,
            &at(&format!("comments/{comment_id}")),
            Some(json!({ "status": "resolved" })),
        )
        .await;
    assert_eq!(patched.1["comment"]["resolvedBy"], "u");
    // Resolved, it cannot be sent; open again, it queues one job, and only one per design.
    let chosen = json!({ "commentIds": [comment_id] });
    assert_eq!(ana.post(&at("comments/send"), chosen.clone()).await.0, 409);
    let reopen = Some(json!({ "status": "open" }));
    ana.send(
        Method::PATCH,
        &at(&format!("comments/{comment_id}")),
        reopen,
    )
    .await;
    let (status, sent) = ana.post(&at("comments/send"), chosen.clone()).await;
    assert_eq!(
        (
            status,
            &sent["job"]["status"],
            &sent["job"]["queuePosition"]
        ),
        (200, &json!("queued"), &json!(1)),
        "{sent}"
    );
    assert_eq!(ana.post(&at("comments/send"), chosen).await.0, 409);
    let job = format!("design-jobs/{}", sent["job"]["id"].as_str().unwrap());
    assert_eq!(ana.get(&job).await.1["job"], sent["job"]);
    assert_eq!(ana.post(&format!("{job}/retry"), json!({})).await.0, 409);
    assert_eq!(vero.post(&format!("{job}/cancel"), json!({})).await.0, 403);
    let (_, cancelled) = ana.post(&format!("{job}/cancel"), json!({})).await;
    assert_eq!(cancelled["job"]["status"], "cancelled", "{cancelled}");
    let (_, again) = ana.post(&format!("{job}/retry"), json!({})).await;
    assert_eq!(again["job"]["status"], "queued", "{again}");
    let job = format!(
        "design-jobs/{}/cancel",
        again["job"]["id"].as_str().unwrap()
    );
    ana.post(&job, json!({})).await;

    // Tweaks, undo, redo and restore, over the revision each was made on.
    let tweak =
        json!({ "expectedRevision": 4, "changes": [{ "name": "--accent", "value": "#ff0000" }] });
    let (status, tweaked) = ana.post(&at("tweaks"), tweak).await;
    assert_eq!(
        (status, &tweaked["files"]),
        (200, &json!(["s.css"])),
        "{tweaked}"
    );
    let step = |revision: i32| json!({ "expectedRevision": revision });
    assert_eq!(
        ana.post(&at("undo"), step(5)).await,
        (200, json!({ "revision": 6 }))
    );
    assert_eq!(
        ana.post(&at("redo"), step(6)).await,
        (200, json!({ "revision": 7 }))
    );
    assert_eq!(ana.post(&at("undo"), step(2)).await.0, 409);
    let (status, restored) = ana.post(&at("revisions/5/restore"), step(7)).await;
    assert_eq!((status, &restored["revision"]["number"]), (200, &json!(8)));
    let unlock = at("locks?path=index.html&elementId=title");
    assert_eq!(ana.send(Method::DELETE, &unlock, None).await.0, 204);
    assert_eq!(ana.send(Method::DELETE, &unlock, None).await.0, 404);

    let deck = "<!doctype html><html><head></head><body><section class=\"slide\" id=\"a\"><h2>Uno</h2></section><section class=\"slide\" id=\"b\"><h2>Dos</h2></section></body></html>";
    let slides_of = design(&store, "deck", &[("index.html", deck)]).await;
    let operation =
        json!({ "expectedRevision": 1, "operation": { "kind": "move", "slideId": "b", "to": 1 } });
    let moved = ana
        .post(&format!("designs/{slides_of}/slides"), operation)
        .await;
    assert_eq!(
        moved,
        (
            200,
            json!({ "revision": 2, "slide": { "id": "b", "number": 1, "title": "Dos" } })
        )
    );

    // Design systems.
    let (status, system) = ana
        .post("design-systems", json!({ "name": "Propio" }))
        .await;
    assert_eq!(
        (status, &system["status"]),
        (201, &json!("draft")),
        "{system}"
    );
    let system_id = system["id"].as_str().unwrap().to_owned();
    let of = |rest: &str| format!("design-systems/{system_id}{rest}");
    let tokens = json!({ "color": { "light": { "--bg": "#fff" }, "dark": {} }, "typography": {}, "spacing": {}, "radius": {}, "shadow": {} });
    let change = json!({ "expectedVersion": 1, "tokens": tokens, "components": [{ "name": "b", "description": "d", "markup": "<b onclick=x>a</b>" }] });
    let (status, saved) = ana.send(Method::PATCH, &of(""), Some(change.clone())).await;
    assert_eq!((status, &saved["version"]), (200, &json!(2)), "{saved}");
    assert_eq!(ana.send(Method::PATCH, &of(""), Some(change)).await.0, 409);
    let active = json!({ "id": system_id });
    assert_eq!(
        ana.send(Method::PUT, "design-systems/active", Some(active.clone()))
            .await
            .0,
        409
    );
    let (_, approved) = ana.post(&of("/approve"), json!({ "version": 2 })).await;
    assert_eq!(approved["status"], "approved", "{approved}");
    assert_eq!(
        ana.send(Method::PUT, "design-systems/active", Some(active))
            .await
            .0,
        200
    );
    let (_, undone) = ana
        .post(&of("/undo"), json!({ "expectedVersion": 2 }))
        .await;
    assert_eq!(
        (&undone["version"], &undone["approvedVersion"]),
        (&json!(3), &json!(2)),
        "{undone}"
    );
    let (_, versions) = ana.get(&of("/versions")).await;
    assert_eq!(versions["versions"].as_array().unwrap().len(), 3);
    let (_, mut detail) = ana.get(&of("")).await;

    // The document the design illustrates, and approving it.
    let unlinked = ana
        .send(
            Method::PUT,
            &at("document"),
            Some(json!({ "docId": "PRD-999" })),
        )
        .await;
    assert_eq!(unlinked.0, 404);
    let link = json!({ "docId": "PRD-001", "sectionAnchor": "s" });
    let (status, linked) = ana.send(Method::PUT, &at("document"), Some(link)).await;
    assert_eq!(
        (status, &linked["design"]["docId"]),
        (200, &json!("PRD-001")),
        "{linked}"
    );
    let (status, preview) = ana.get("documents/PRD-001/design-pins").await;
    assert_eq!(status, 200, "{preview}");
    let (status, approved) = ana.post("documents/PRD-001/design-pins", json!({})).await;
    assert_eq!(
        (status, &approved["designs"][0]["revision"]),
        (200, &json!(8)),
        "{approved}"
    );

    // The tools of the MCP.
    let of = json!({ "design_id": id });
    let listed_designs = tool(gateway, "list_designs", json!({ "document_id": "PRD-001" })).await;
    let got = tool(gateway, "get_design", of.clone()).await;
    let read = tool(
        gateway,
        "read_design_file",
        json!({ "design_id": id, "path": "index.html", "limit": 40 }),
    )
    .await;
    let diff = tool(
        gateway,
        "diff_design",
        json!({ "design_id": id, "from_revision": 1 }),
    )
    .await;
    let validated = tool(gateway, "validate_design", of.clone()).await;
    let commented = tool(gateway, "list_design_comments", of.clone()).await;
    let tokens = tool(gateway, "read_design_system", of.clone()).await;
    let skills = tool(gateway, "load_design_skill", json!({})).await;
    let skill = tool(gateway, "load_design_skill", json!({ "skill": "deck" })).await;
    let seed_of = json!({ "skill": "deck", "path": "seed.html" });
    let seed = tool(gateway, "read_design_skill_file", seed_of).await;
    let unknown = json!({ "skill": "nope" });
    assert_eq!(
        tool(gateway, "load_design_skill", unknown).await["error"],
        "no_such_skill"
    );
    let missing = json!({ "design_id": "00000000-0000-4000-8000-000000000009" });
    assert_eq!(
        tool(gateway, "get_design", missing).await["error"],
        "not_found"
    );
    let created = tool(
        gateway,
        "create_design",
        json!({ "title": " Nuevo ", "kind": "landing" }),
    )
    .await;
    assert_eq!(
        (&created["title"], &created["revision"]),
        (&json!("Nuevo"), &json!(0))
    );
    let new = created["designId"].clone();
    let write = json!({ "design_id": new, "path": "index.html", "content": SCREEN, "expected_version": null });
    let saved = tool(gateway, "write_design_file", write.clone()).await;
    assert_eq!(
        (&saved["version"], &saved["revision"]),
        (&json!(1), &json!(1)),
        "{saved}"
    );
    assert_eq!(
        tool(gateway, "write_design_file", write).await["error"],
        "file_exists"
    );
    let patch = json!({ "design_id": new, "path": "index.html", "expected_version": 1,
        "expected_text": "Hola", "replacement": "Chau" });
    assert_eq!(
        tool(gateway, "patch_design_file", patch).await["version"],
        2
    );

    // What all of it reads like.
    let node: Value = serde_json::from_str(include_str!("fixtures/design.json")).unwrap();
    let (_, listed) = ana.get(&at("comments")).await;
    let (_, screen) = ana.get(&at("file?path=index.html")).await;
    assert_eq!(
        detail.as_object_mut().unwrap().remove("source"),
        Some("project".into())
    );
    for (name, ours) in [
        ("comments", &listed["comments"]),
        ("list", &listed_designs["designs"]),
        ("get", &got),
        ("content", &read["content"]),
        ("diff", &diff),
        ("issues", &validated["issues"]),
        ("mcpComments", &commented["comments"]),
        ("preview", &preview),
        ("tokensCss", &tokens["tokensCss"]),
        ("screen", &screen["file"]["content"]),
        ("system", &detail),
    ] {
        assert_eq!(stable(ours), stable(&node[name]), "{name}");
    }
    // The shipped skills, as their files are.
    assert!(skills["skills"].as_str().unwrap().contains("(deck)"));
    assert_eq!(skill["skill"], "deck");
    assert_eq!(
        seed["content"],
        include_str!("../../../packages/design-content/skills/deck/deck/seed.html")
    );
    let (_, catalog) = ana.get("catalog").await;
    assert!(!catalog["entries"].as_array().unwrap().is_empty());
}

const DOC: &str =
    "<!doctype html>\n<html><head><title>T</title></head><body><h1>Hola</h1></body></html>\n";

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
#[allow(clippy::too_many_lines)] // one story, told in order
async fn the_catalog_and_the_design_jobs() {
    let (pool, database) = postgres::database_with_url(SEED).await;
    let gateway = gateway(&database, true).await;
    let ana = Client { gateway, user: "u" };
    let vero = Client { gateway, user: "v" };

    let skill = json!({ "type": "skill", "name": "Mi skill", "when": "Siempre",
        "files": [{ "path": "SKILL.md", "content": "---\nname: x\n---\nHacelo azul" }] });
    let (status, saved) = ana.post("catalog/own", skill.clone()).await;
    assert_eq!((status, &saved["version"]), (201, &json!(1)), "{saved}");
    assert_eq!(vero.post("catalog/own", skill).await.0, 403);
    let bad = json!({ "type": "skill", "name": "Otra", "when": "x",
        "files": [{ "path": "SKILL.md", "content": "a" }, { "path": "run.sh", "content": "b" }] });
    assert_eq!(ana.post("catalog/own", bad).await.0, 400);
    let id = saved["id"].as_str().unwrap();
    let review = format!("catalog/own/{id}/review");
    let approve = json!({ "version": 1, "decision": "approved" });
    assert_eq!(ana.post(&review, approve.clone()).await.0, 200);
    assert_eq!(ana.post(&review, approve).await.0, 409);
    let (status, card) = vero.get(&format!("catalog/skill/{id}")).await;
    assert_eq!((status, &card["entry"]["origin"]), (200, &json!("user")));
    let loaded = tool(
        gateway,
        "load_design_skill",
        json!({ "skill": format!("own-{id}") }),
    )
    .await;
    assert!(loaded["instructions"]
        .as_str()
        .unwrap()
        .contains("Hacelo azul"));

    let template = json!({ "type": "template", "name": "Mía", "when": "Siempre",
        "files": [{ "path": "index.html", "content": DOC }] });
    let (status, saved) = ana.post("catalog/own", template).await;
    assert_eq!(status, 201, "{saved}");
    let start = format!("catalog/template/{}/designs", saved["id"].as_str().unwrap());
    // Pending: not offered yet.
    assert_eq!(ana.post(&start, json!({})).await.0, 404);
    let (_, shipped) = ana.get("catalog?type=template&status=ready").await;
    let shipped = shipped["entries"][0]["id"].as_str().unwrap().to_owned();
    let (status, used) = ana
        .post(&format!("catalog/template/{shipped}/designs"), json!({}))
        .await;
    assert_eq!(status, 201, "{used}");
    let design = used["designId"].as_str().unwrap();
    let keep = format!("designs/{design}/template");
    let (status, kept) = ana.post(&keep, json!({ "name": "Copia" })).await;
    assert_eq!(
        (status, &kept["status"]),
        (201, &json!("pending")),
        "{kept}"
    );

    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO agent_jobs (id, org_id, design_id, kind, status, request, requested_by) \
         VALUES ($2, 'o1', $1::uuid, 'design', 'succeeded', '{}', 'u')",
    )
    .bind(design)
    .bind(Uuid::from_u128(0x1111_1111_1111_4111_8111_1111_1111_1111))
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let (status, jobs) = vero.get("design-jobs").await;
    assert_eq!(
        (
            status,
            &jobs["jobs"][0]["status"],
            &jobs["availability"]["enabled"]
        ),
        (200, &json!("succeeded"), &json!(false)),
        "{jobs}"
    );
    assert_eq!(
        jobs["quota"]["design"],
        json!({ "used": 0, "limit": 1_000_000 })
    );
    let events = format!(
        "design-jobs/{}/events",
        Uuid::from_u128(0x1111_1111_1111_4111_8111_1111_1111_1111)
    );
    let (status, stream) = ana.get(&events).await;
    let stream = stream
        .as_str()
        .unwrap_or_else(|| panic!("{status} {stream}"));
    assert!(
        status == 200 && stream.starts_with("event: done\ndata: {"),
        "{stream}"
    );

    // Sources, imports and their refusals. Nothing is allowed out in this server.
    let (status, found) = vero.get("connectors").await;
    assert_eq!(
        (status, &found["canManage"], &found["connectors"][0]["key"]),
        (200, &json!(false), &json!("proyecto")),
        "{found}"
    );
    let source = json!({ "name": "Ventas", "url": "https://x.test/a", "minIntervalSeconds": 60 });
    assert_eq!(ana.post("connectors", source.clone()).await.0, 400);
    assert_eq!(vero.post("connectors", source).await.0, 403);
    let (status, data) = vero.get(&format!("designs/{design}/data")).await;
    assert_eq!((status, &data["sources"]), (200, &json!([])), "{data}");
    let (status, sources) = ana.get("design-import").await;
    assert_eq!(
        (
            status,
            &sources["capabilities"][0]["reason"],
            &sources["capabilities"][2]["available"]
        ),
        (200, &json!("network_disabled"), &json!(true)),
        "{sources}"
    );
    let asked = json!({ "source": "url", "url": "https://x.test/" });
    assert_eq!(ana.post("design-import", asked).await.0, 409);
}

/// A job of `design` that was cancelled after `writes` wrote it.
async fn cancelled_job(pool: &sqlx::PgPool, design: Uuid, writes: &[&str]) -> Uuid {
    let scoped = || async {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
            .execute(&mut *tx)
            .await
            .unwrap();
        tx
    };
    let mut tx = scoped().await;
    let job: Uuid = sqlx::query_scalar(
        "INSERT INTO agent_jobs (org_id, design_id, kind, status, request, requested_by, started_at) \
         VALUES ('o1', $1, 'design', 'cancelled', '{}', 'u', now()) RETURNING id",
    )
    .bind(design)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let store = DesignStore::new(pool.clone(), "o1", Arc::new(NativeScreens)).for_job(job);
    let author = Author::new("u", Origin::Agent, "lo que se pidió");
    for content in writes {
        store
            .replace_files(design, &[("index.html", content)], &author)
            .await
            .unwrap();
    }
    let mut tx = scoped().await;
    sqlx::query("UPDATE agent_jobs SET finished_at = now() WHERE id = $1")
        .bind(job)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    job
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn what_a_cancelled_job_wrote_is_kept_or_discarded() {
    let (pool, database) = postgres::database_with_url(SEED).await;
    let gateway = gateway(&database, true).await;
    let ana = Client { gateway, user: "u" };
    let vero = Client { gateway, user: "v" };
    let store = DesignStore::new(pool.clone(), "o1", Arc::new(NativeScreens));
    let (keep, discard) = (json!({ "action": "keep" }), json!({ "action": "discard" }));
    let page = |word: &str| {
        format!("<!doctype html><html><head></head><body><h1>{word}</h1></body></html>")
    };
    let of = |job: Uuid| format!("design-jobs/{job}");
    let at = |job: Uuid| format!("design-jobs/{job}/written");
    let content = |design: Uuid| {
        let store = store.clone();
        async move {
            let file = store.read_file(design, "index.html").await.unwrap();
            file.map(|file| file.content)
        }
    };

    // A new design is emptied, once.
    let new = store
        .create(NewDesign::new(PROJECT, "T", "web_prototype", "u"))
        .await
        .unwrap();
    let job = cancelled_job(&pool, new, &[&page("Nuevo")]).await;
    let (_, seen) = ana.get(&of(job)).await;
    assert_eq!(
        (
            &seen["job"]["written"],
            &seen["job"]["designIsNew"],
            &seen["job"]["saved"]
        ),
        (&json!("undecided"), &json!(true), &json!(["index.html"])),
        "{seen}"
    );
    assert_eq!(vero.post(&at(job), discard.clone()).await.0, 403);
    let (status, done) = ana.post(&at(job), discard.clone()).await;
    assert_eq!(
        (status, &done["job"]["written"]),
        (200, &json!("discarded")),
        "{done}"
    );
    assert_eq!(content(new).await, None);
    assert_eq!(ana.post(&at(job), keep.clone()).await.0, 409);

    // A design that was there goes back to how it was.
    let old = design(&store, "web_prototype", &[("index.html", &page("Antes"))]).await;
    let job = cancelled_job(&pool, old, &[&page("Uno"), &page("Dos")]).await;
    assert_eq!(ana.post(&at(job), discard.clone()).await.0, 200);
    assert!(content(old).await.unwrap().contains("Antes"));

    // Changed by a person since: it can only be kept.
    let job = cancelled_job(&pool, old, &[&page("Tres")]).await;
    let hand = Author::new("u", Origin::Manual, "a mano");
    store
        .replace_files(old, &[("index.html", &page("Mío"))], &hand)
        .await
        .unwrap();
    assert_eq!(ana.post(&at(job), discard.clone()).await.0, 409);
    let (_, jobs) = ana.get("design-jobs").await;
    assert_eq!(jobs["jobs"][0]["written"], "keep_only", "{jobs}");
    assert!(content(old).await.unwrap().contains("Mío"));
    let (status, kept) = ana.post(&at(job), keep).await;
    assert_eq!(
        (status, &kept["job"]["written"]),
        (200, &json!("kept")),
        "{kept}"
    );

    // The same person restoring while it ran is not the job's doing.
    let restored = design(&store, "web_prototype", &[("index.html", &page("Base"))]).await;
    let job = cancelled_job(&pool, restored, &[&page("Del trabajo")]).await;
    store
        .restore_revision(restored, 1, "u", None)
        .await
        .unwrap();
    still_running(&pool, job).await;
    assert_eq!(ana.post(&at(job), discard.clone()).await.0, 409);

    // A decision that cannot be recorded changes nothing of the design.
    let stuck = design(&store, "web_prototype", &[("index.html", &page("Fija"))]).await;
    let job = cancelled_job(&pool, stuck, &[&page("Escrita")]).await;
    owner(&database, "ALTER TABLE agent_job_events ADD CONSTRAINT no_decision CHECK (data->>'type' <> 'written') NOT VALID").await;
    assert_eq!(ana.post(&at(job), discard.clone()).await.0, 500);
    assert!(content(stuck).await.unwrap().contains("Escrita"));
    owner(
        &database,
        "ALTER TABLE agent_job_events DROP CONSTRAINT no_decision",
    )
    .await;

    // Nothing written.
    let job = cancelled_job(&pool, old, &[]).await;
    let (_, seen) = ana.get(&of(job)).await;
    assert_eq!(seen["job"]["written"], "none", "{seen}");
    assert_eq!(ana.post(&at(job), discard).await.0, 409);
}

/// The job ended only now: what was done to the design until here was done while it ran.
async fn still_running(pool: &sqlx::PgPool, job: Uuid) {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query("UPDATE agent_jobs SET finished_at = now() WHERE id = $1")
        .bind(job)
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
}

/// Runs `sql` as the owner of the schema of the database at `url`.
async fn owner(url: &str, sql: &'static str) {
    let (_, name) = url.rsplit_once('/').unwrap();
    let options: sqlx::postgres::PgConnectOptions = std::env::var("PRDM_TEST_OWNER_URL")
        .unwrap()
        .parse()
        .unwrap();
    let mut connection: sqlx::PgConnection =
        sqlx::Connection::connect_with(&options.database(name))
            .await
            .unwrap();
    sqlx::raw_sql(sql).execute(&mut connection).await.unwrap();
}
