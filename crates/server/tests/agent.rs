//! The chat of the document agent (SDD-183) against a fake model server: no paid call is ever made.
//! Ignored unless asked for: it needs the Postgres of `tests/auth.rs`, a `FalkorDB`
//! (`PRDM_TEST_FALKOR_PORT`, `PRDM_TEST_FALKOR_PASSWORD`) and `node` with the repository's `node_modules`.

mod support;

#[path = "support/postgres.rs"]
mod postgres;
#[path = "support/project.rs"]
#[allow(dead_code)] // the Node half of the engine tests is not used here
mod project;

use std::{
    collections::VecDeque,
    convert::Infallible,
    net::SocketAddr,
    process::Command,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    body::{Body, Bytes},
    extract::State,
    http::HeaderMap,
    routing::{any, post},
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::StreamExt;
use prdm_server::{
    auth::{issue_csrf, CookieMode, Cookies},
    engine,
    store::graph::GraphPublisher,
};
use serde_json::{json, Value};
use sqlx::PgPool;
use yrs::{Doc, Map, ReadTxn, StateVector, Text, Transact};

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const BODY: &str = "## Alcance\n\nñandú 😀 texto viejo y texto viejo.\n";

const PEOPLE: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES ('u1', 'Ana', 'ana@example.test', now(), now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ('m1', 'o1', 'u1', 'owner', now());
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  VALUES ('s1', 'token-of-ana-0000000000000000000', 'u1', now() + interval '1 day', now(), now());
"#;

/// What the fake model answers to one call.
enum Reply {
    Calls(Vec<(&'static str, Value)>),
    Text(&'static str),
    /// Says a word and then nothing.
    Hang,
}

#[derive(Clone, Default)]
struct Model {
    replies: Arc<Mutex<VecDeque<Reply>>>,
    asked: Arc<Mutex<Vec<Value>>>,
}

fn chunk(value: &Value) -> Bytes {
    Bytes::from(format!("data: {value}\n\n"))
}

async fn complete(State(model): State<Model>, body: Bytes) -> Body {
    model
        .asked
        .lock()
        .unwrap()
        .push(serde_json::from_slice(&body).unwrap());
    let reply = model.replies.lock().unwrap().pop_front();
    let (delta, finish) = match reply.unwrap_or(Reply::Text("fin")) {
        Reply::Calls(calls) => {
            let calls: Vec<Value> = calls
                .iter()
                .enumerate()
                .map(|(index, (name, arguments))| {
                    json!({ "index": index, "id": format!("call_{index}_{name}"), "type": "function",
                        "function": { "name": name, "arguments": arguments.to_string() } })
                })
                .collect();
            (json!({ "tool_calls": calls }), "tool_calls")
        }
        Reply::Text(text) => (json!({ "content": text }), "stop"),
        Reply::Hang => {
            let first = chunk(&json!({ "choices": [{ "delta": { "content": "a medias" } }] }));
            let rest = futures_util::stream::pending::<Bytes>();
            return Body::from_stream(
                futures_util::stream::iter([first])
                    .chain(rest)
                    .map(Ok::<_, Infallible>),
            );
        }
    };
    let chunks = [
        chunk(&json!({ "choices": [{ "delta": delta }] })),
        chunk(&json!({ "choices": [{ "delta": {}, "finish_reason": finish }] })),
        chunk(&json!({ "choices": [], "usage":
            { "prompt_tokens": 100, "completion_tokens": 10, "total_tokens": 110 } })),
        Bytes::from_static(b"data: [DONE]\n\n"),
    ];
    Body::from_stream(futures_util::stream::iter(chunks.map(Ok::<_, Infallible>)))
}

/// Node running a turn of Construir: says a word and, unless told to end, nothing more.
async fn node_turn(body: String) -> Body {
    let first = futures_util::stream::iter([Ok::<_, Infallible>(Bytes::from_static(b"a medias"))]);
    if body.contains("fin") {
        return Body::from_stream(first);
    }
    Body::from_stream(first.chain(futures_util::stream::pending()))
}

struct Setup {
    gateway: SocketAddr,
    pool: PgPool,
    model: Model,
    cookie: String,
    csrf: String,
    config: prdm_server::config::Config,
}

async fn setup(extra: &[(&str, &str)]) -> Setup {
    let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    let (falkor_port, falkor_password) = (
        var("PRDM_TEST_FALKOR_PORT"),
        var("PRDM_TEST_FALKOR_PASSWORD"),
    );
    let (pool, database) = postgres::database_with_url(project::SEED).await;
    let owner = seed_owner(&database).await;
    sqlx::raw_sql(PEOPLE).execute(&owner).await.unwrap();
    let namespace = database.rsplit_once('/').unwrap().1.to_owned();

    // The published documents and their graph.
    let project = project::seed(&pool).await;
    let graph = format!("redis://:{falkor_password}@127.0.0.1:{falkor_port}");
    let publisher = GraphPublisher::new(&graph, Some(namespace.clone())).unwrap();
    engine::project_if_dirty(&pool, &publisher, &project)
        .await
        .unwrap();
    write_working_copy(&owner, "FR-001").await;

    let model = Model::default();
    let fake = support::serve(
        Router::new()
            .route("/chat/completions", post(complete))
            .with_state(model.clone()),
    )
    .await;
    let node = support::serve(
        Router::new()
            .route(
                "/api/app/organizations/{org}/projects/{project}/construir/conversations/{id}/messages",
                post(node_turn),
            )
            .fallback(any(|| async { "node" })),
    )
    .await;
    let vars: Vec<(String, String)> = [
        ("PRDM_GATEWAY_UPSTREAM", format!("http://{node}")),
        ("DATABASE_URL", database),
        ("BETTER_AUTH_SECRET", SECRET.into()),
        ("PRDM_PUBLIC_URL", "http://localhost:4601".into()),
        ("FALKORDB_PASSWORD", falkor_password),
        ("PRDM_FALKORDB_PORT", falkor_port),
        ("FALKORDB_GRAPH_NAMESPACE", namespace),
        ("PRDM_GATEWAY_AGENT", "1".into()),
        ("DEEPSEEK_API_KEY", "fake".into()),
        ("DEEPSEEK_BASE_URL", format!("http://{fake}")),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value))
    .chain(
        extra
            .iter()
            .map(|(n, v)| ((*n).to_owned(), (*v).to_owned())),
    )
    .collect();
    let config = prdm_server::config::Config::from_vars(|name| {
        let found = vars.iter().rev().find(|(n, _)| n == name);
        found.map(|(_, value)| value.clone())
    })
    .unwrap();
    let gateway = support::serve(prdm_server::app(&config)).await;
    let line = Cookies::new(SECRET, CookieMode::Http)
        .signed_in("token-of-ana-0000000000000000000", false)
        .remove(0);
    let csrf = issue_csrf(&HeaderMap::new(), false);
    let secret = csrf.set_cookie.unwrap();
    Setup {
        gateway,
        pool: owner,
        model,
        cookie: format!(
            "{}; {}",
            line.split(';').next().unwrap(),
            secret.split(';').next().unwrap()
        ),
        csrf: csrf.token,
        config,
    }
}

/// The owner of the schema sees every row: what the test seeds and reads.
async fn seed_owner(database: &str) -> PgPool {
    let name = database.rsplit_once('/').unwrap().1;
    let owner = std::env::var("PRDM_TEST_OWNER_URL").unwrap();
    let (server, _) = owner.rsplit_once('/').unwrap();
    PgPool::connect(&format!("{server}/{name}")).await.unwrap()
}

async fn write_working_copy(pool: &PgPool, doc_id: &str) {
    let options = yrs::Options {
        offset_kind: yrs::OffsetKind::Utf16,
        skip_gc: true,
        ..yrs::Options::default()
    };
    let doc = Doc::with_options(options);
    let fm = doc.get_or_insert_map("fm");
    let body = doc.get_or_insert_text("body");
    let mut txn = doc.transact_mut();
    fm.insert(&mut txn, "title", "Título vivo");
    fm.insert(&mut txn, "status", "approved");
    body.insert(&mut txn, 0, BODY);
    let state = txn.encode_state_as_update_v1(&StateVector::default());
    drop(txn);
    sqlx::query("UPDATE documents SET working_state = $1, origin = 'collab' WHERE doc_id = $2")
        .bind(state)
        .bind(doc_id)
        .execute(pool)
        .await
        .unwrap();
}

impl Setup {
    fn post(&self, path: &str, body: &Value) -> reqwest::RequestBuilder {
        let url = format!(
            "http://{}/api/app/organizations/one/projects/p/documents/FR-001/agent/{path}",
            self.gateway
        );
        reqwest::Client::new()
            .post(url)
            .header("cookie", &self.cookie)
            .header("sec-fetch-site", "same-origin")
            .header("x-csrf-token", &self.csrf)
            .header("x-construir-turn", "t1")
            .body(body.to_string())
    }

    /// A request to Construir's conversations; `path` is what follows that prefix.
    fn construir(&self, path: &str, body: &Value) -> reqwest::RequestBuilder {
        let url = format!(
            "http://{}/api/app/organizations/one/projects/p/construir/conversations{path}",
            self.gateway
        );
        reqwest::Client::new()
            .post(url)
            .header("cookie", &self.cookie)
            .header("sec-fetch-site", "same-origin")
            .header("x-csrf-token", &self.csrf)
            .body(body.to_string())
    }

    async fn made(&self, path: &str, body: &Value) -> (u16, Value) {
        let response = self.construir(path, body).send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(json!(text)))
    }

    fn say(&self, replies: Vec<Reply>) {
        self.model.replies.lock().unwrap().extend(replies);
    }

    async fn saved(&self) -> Vec<(String, String, Option<String>, Option<String>)> {
        sqlx::query_as(
            "SELECT role::text, content, tool_name, finish_reason FROM agent_messages ORDER BY seq",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    async fn spent(&self) -> i64 {
        sqlx::query_scalar("SELECT coalesce(sum(total_tokens), 0)::bigint FROM llm_usage")
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

/// The events of a whole stream.
fn events(stream: &str) -> Vec<Value> {
    stream
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .map(|data| serde_json::from_str(data).unwrap())
        .collect()
}

/// What Yjs reads at the anchors of a proposal.
fn quoted_by_yjs(state: &[u8], edit: &Value) -> String {
    const SCRIPT: &str = r"
        const Y = require('yjs');
        const [state, start, end] = process.argv.slice(1).map((v) => Buffer.from(v, 'base64'));
        const doc = new Y.Doc({ gc: false });
        Y.applyUpdate(doc, state);
        const at = (bytes) => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(bytes), doc).index;
        process.stdout.write(doc.getText('body').toString().slice(at(start), at(end)));
    ";
    let output = Command::new("node")
        .args(["-e", SCRIPT, &STANDARD.encode(state)])
        .arg(edit["anchorStart"].as_str().unwrap())
        .arg(edit["anchorEnd"].as_str().unwrap())
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .output()
        .expect("node runs");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap()
}

#[tokio::test]
#[ignore = "needs Postgres, FalkorDB and node"]
#[allow(clippy::too_many_lines)] // one turn, read from both ends
async fn a_turn_runs_the_tools_proposes_an_edit_and_is_saved() {
    let setup = setup(&[]).await;
    let edits = json!([
        { "expectedText": "texto viejo", "occurrence": 1, "replacement": "texto nuevo" },
        { "expectedText": "ñandú 😀", "replacement": "choique" },
        { "expectedText": ".\n", "replacement": "!\n" },
    ]);
    setup.say(vec![
        Reply::Calls(vec![
            ("read_document", json!({})),
            ("get_project_status", json!({})),
            ("get_product_tree", json!({})),
            ("get_node", json!({ "id": "BC-001" })),
            ("get_feature_branch", json!({ "featureId": "FR-001" })),
            ("search_project", json!({ "query": "comillas" })),
            ("get_template", json!({ "kind": "BC" })),
            ("validate_document", json!({ "mode": "publish" })),
            ("read_document", json!({ "page": 0 })),
        ]),
        Reply::Calls(vec![
            ("propose_edit", json!({ "summary": "s", "edits": edits, "fields": { "set": { "tags": ["a"] } } })),
            ("propose_edit", json!({ "summary": "s", "edits": [{ "expectedText": "no está", "replacement": "x" }] })),
        ]),
        Reply::Text("Listo."),
    ]);

    let response = setup.post("messages", &json!({ "message": "mejorá esto" }));
    let response = response.send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["content-type"], "text/event-stream");
    let events = events(&response.text().await.unwrap());
    assert_eq!(events[0]["type"], "message_start");
    assert_eq!(
        events.last().unwrap(),
        &json!({ "type": "done", "finishReason": "stop" })
    );

    let results: Vec<(String, bool, Value)> = events
        .iter()
        .filter(|event| event["type"] == "tool_result")
        .map(|event| {
            let result = serde_json::from_str(event["resultJson"].as_str().unwrap()).unwrap();
            let name = event["toolCall"]["name"].as_str().unwrap().to_owned();
            (name, event["ok"] == true, result)
        })
        .collect();
    let [read, status, tree, node, branch, search, template, validation, bad_page, proposed, missing] =
        &results[..]
    else {
        panic!("{results:#?}");
    };
    for result in [
        read, status, tree, node, branch, search, template, validation, proposed,
    ] {
        assert!(result.1, "{result:?}");
    }
    assert_eq!(
        read.2["body"],
        "1: ## Alcance\n2: \n3: ñandú 😀 texto viejo y texto viejo.\n4: "
    );
    assert_eq!(read.2["fields"]["title"], "Título vivo");
    assert_eq!(
        status.2["workOrders"],
        json!({ "total": 2, "byStatus": { "done": 1, "pending": 1 } })
    );
    assert_eq!(
        status.2["recentBlueprints"][0]["id"]
            .as_str()
            .map(|id| id.ends_with("-001")),
        Some(true)
    );
    assert_eq!(tree.2["features"][0]["id"], "BC-001");
    assert_eq!(tree.2["features"][0]["children"][0]["id"], "FR-001");
    assert_eq!(
        (node.2["found"].clone(), node.2["node"]["body"].clone()),
        (json!(true), Value::Null)
    );
    assert_eq!(branch.2["found"], true);
    assert!(!search.2["hits"].as_array().unwrap().is_empty());
    assert!(template.2["template"].as_str().unwrap().contains("## "));
    assert!(validation.2["issues"].is_array());
    assert_eq!(bad_page.2["error"]["code"], "invalid_arguments");
    assert_eq!(missing.2["error"]["code"], "text_not_found");

    let (edits, fields, state): (Value, Value, Vec<u8>) = sqlx::query_as(
        "SELECT p.edits, p.fields_set, d.working_state FROM agent_proposals p JOIN documents d ON d.id = p.document_id",
    )
    .fetch_one(&setup.pool)
    .await
    .unwrap();
    assert_eq!(fields, json!({ "tags": ["a"] }));
    let quoted: Vec<String> = (0..3).map(|at| quoted_by_yjs(&state, &edits[at])).collect();
    assert_eq!(quoted, ["texto viejo", "ñandú 😀", ".\n"]);

    let saved = setup.saved().await;
    assert_eq!(saved.first().unwrap().0, "user");
    assert_eq!(saved.first().unwrap().1, "mejorá esto");
    assert_eq!(saved.last().unwrap().1, "Listo.");
    assert_eq!(saved.last().unwrap().3.as_deref(), Some("stop"));
    assert_eq!(saved.len(), 1 + 1 + 9 + 1 + 2 + 1);
    assert_eq!(setup.spent().await, 330);

    // The next turn replays what was said.
    let next = setup.post("messages", &json!({ "message": "otra" }));
    next.send().await.unwrap().text().await.unwrap();
    let asked = setup.model.asked.lock().unwrap();
    let messages = asked.last().unwrap()["messages"]
        .as_array()
        .unwrap()
        .clone();
    assert!(messages[0]["content"]
        .as_str()
        .unwrap()
        .contains("- Document id: FR-001"));
    assert_eq!(messages[1]["content"], "mejorá esto");
    assert_eq!(messages.len(), 1 + saved.len() + 1);
}

/// Reads the stream until the model has said its word.
async fn until_said(
    response: reqwest::Response,
) -> (
    String,
    impl futures_util::Stream<Item = reqwest::Result<Bytes>> + Unpin,
) {
    let mut stream = response.bytes_stream();
    let mut read = String::new();
    while !read.contains("a medias") {
        read.push_str(std::str::from_utf8(&stream.next().await.unwrap().unwrap()).unwrap());
    }
    (read, stream)
}

async fn rest(
    mut read: String,
    mut stream: impl futures_util::Stream<Item = reqwest::Result<Bytes>> + Unpin,
) -> Vec<Value> {
    while let Some(bytes) = stream.next().await {
        read.push_str(std::str::from_utf8(&bytes.unwrap()).unwrap());
    }
    events(&read)
}

#[tokio::test]
#[ignore = "needs Postgres, FalkorDB and node"]
async fn a_turn_is_stopped_by_its_person_or_by_the_end_of_their_session() {
    let setup = setup(&[]).await;
    let aborted = json!({ "type": "done", "finishReason": "aborted" });
    let message = json!({ "message": "hola" });

    setup.say(vec![Reply::Hang]);
    let response = setup.post("messages", &message).send().await.unwrap();
    let (read, stream) = until_said(response).await;
    let busy = setup.post("messages", &message).send().await.unwrap();
    assert_eq!(busy.status(), 409);
    let stop = setup.post("stop", &json!({ "turnId": "t1" })).send();
    let (stopped, events) = tokio::join!(stop, rest(read, stream));
    assert_eq!(
        stopped.unwrap().text().await.unwrap(),
        r#"{"stopped":true}"#
    );
    assert_eq!(events.last(), Some(&aborted));
    let saved = setup.saved().await;
    assert_eq!(saved.last().unwrap().1, "a medias");
    assert_eq!(saved.last().unwrap().3.as_deref(), Some("aborted"));

    setup.say(vec![Reply::Hang]);
    let response = setup.post("messages", &message).send().await.unwrap();
    let (read, stream) = until_said(response).await;
    sqlx::query("DELETE FROM session")
        .execute(&setup.pool)
        .await
        .unwrap();
    let events = tokio::time::timeout(Duration::from_secs(12), rest(read, stream))
        .await
        .expect("a turn without a session is cut");
    assert_eq!(events.last(), Some(&aborted));
    let after = setup.post("messages", &message).send().await.unwrap();
    assert_eq!(after.status(), 401);
}

#[tokio::test]
#[ignore = "needs Postgres, FalkorDB and node"]
async fn what_stops_a_message_before_the_model_is_asked() {
    let setup = setup(&[
        ("PRDM_AGENT_DAILY_TOKENS_PER_ORG", "1000"),
        ("PRDM_AGENT_RPM_PER_USER", "2"),
    ])
    .await;
    let empty = setup
        .post("messages", &json!({ "message": "" }))
        .send()
        .await
        .unwrap();
    assert_eq!(empty.status(), 400);
    let over = setup
        .post("messages", &json!({ "message": "hola" }))
        .send()
        .await
        .unwrap();
    assert_eq!(over.status(), 429);
    assert!(over
        .text()
        .await
        .unwrap()
        .contains("this organization has used its daily token budget"));
    let again = setup
        .post("messages", &json!({ "message": "hola" }))
        .send()
        .await
        .unwrap();
    assert_eq!(again.status(), 429);
    let limited = setup
        .post("messages", &json!({ "message": "hola" }))
        .send()
        .await
        .unwrap();
    assert!(limited.headers().contains_key("retry-after"));
    assert!(setup.saved().await.is_empty());
    assert!(setup.model.asked.lock().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "needs Postgres, FalkorDB and node"]
async fn a_conversation_of_construir_is_created_and_forked() {
    let setup = setup(&[]).await;
    let (status, created) = setup.made("", &json!({ "docId": "FR-001" })).await;
    assert_eq!(status, 200, "{created}");
    let conversation = &created["conversation"];
    assert_eq!(conversation["docId"], "FR-001");
    assert!(conversation["title"].is_string());
    assert_eq!(setup.made("", &json!({ "docId": "FR-999" })).await.0, 404);
    assert_eq!(setup.made("", &json!({ "title": "a\nb" })).await.0, 400);
    assert_eq!(setup.made("", &json!({ "other": 1 })).await.0, 400);

    let id = conversation["id"].as_str().unwrap().to_owned();
    sqlx::query(
        "INSERT INTO agent_messages (org_id, conversation_id, seq, role, content, tool_calls, tool_call_id, total_tokens) \
         VALUES ('o1', $1::uuid, 1, 'user', 'hola', NULL, NULL, NULL), \
                ('o1', $1::uuid, 2, 'assistant', '', '[{\"id\":\"c\",\"name\":\"t\",\"argumentsJson\":\"{}\"}]', NULL, 7), \
                ('o1', $1::uuid, 3, 'tool', '{}', NULL, 'c', NULL), \
                ('o1', $1::uuid, 4, 'assistant', 'listo', NULL, NULL, 9)",
    )
    .bind(&id)
    .execute(&setup.pool)
    .await
    .unwrap();
    let message = |seq: i32| {
        let pool = setup.pool.clone();
        let id = id.clone();
        async move {
            sqlx::query_scalar::<_, String>(
                "SELECT id::text FROM agent_messages WHERE conversation_id = $1::uuid AND seq = $2",
            )
            .bind(id)
            .bind(seq)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };

    let fork = format!("/{id}/fork");
    // Cut at the call: its result comes along.
    let asked = json!({ "messageId": message(2).await });
    let (status, forked) = setup.made(&fork, &asked).await;
    assert_eq!(status, 200, "{forked}");
    assert_eq!(forked["conversation"]["forkedFromId"], id.as_str());
    assert_eq!(forked["conversation"]["docId"], "FR-001");
    let copied: Vec<(i32, String, Option<i32>)> = sqlx::query_as(
        "SELECT seq, role::text, total_tokens FROM agent_messages WHERE conversation_id = $1::uuid ORDER BY seq",
    )
    .bind(forked["conversation"]["id"].as_str().unwrap())
    .fetch_all(&setup.pool)
    .await
    .unwrap();
    let expected = [(1, "user"), (2, "assistant"), (3, "tool")];
    assert_eq!(copied.len(), expected.len());
    for (row, (seq, role)) in copied.iter().zip(expected) {
        assert_eq!((row.0, row.1.as_str(), row.2), (seq, role, None));
    }
    let unknown = json!({ "messageId": "00000000-0000-0000-0000-000000000000" });
    assert_eq!(setup.made(&fork, &unknown).await.0, 404);
    assert_eq!(setup.made("/nada/fork", &unknown).await.0, 404);
    assert_eq!(setup.made(&fork, &json!({})).await.0, 400);
}

#[tokio::test]
#[ignore = "needs Postgres, FalkorDB and node"]
async fn both_chats_share_one_turn_per_person_and_a_shutdown_ends_it() {
    let setup = setup(&[]).await;
    let turn = "/00000000-0000-0000-0000-000000000000/messages";
    let message = json!({ "message": "hola" });
    let over = json!({ "message": "fin" });

    // A turn of Construir holds the place while Node streams it.
    let relayed = setup.construir(turn, &message).send().await.unwrap();
    let (_, stream) = until_said(relayed).await;
    let busy = setup.post("messages", &message).send().await.unwrap();
    assert_eq!(busy.status(), 409);
    drop(stream);
    tokio::time::sleep(Duration::from_millis(500)).await;
    let ended = setup.construir(turn, &over).send().await.unwrap();
    assert_eq!(ended.text().await.unwrap(), "a medias");

    // And a turn of the document chat holds it against Construir.
    setup.say(vec![Reply::Hang]);
    let response = setup.post("messages", &message).send().await.unwrap();
    let (read, stream) = until_said(response).await;
    let busy = setup.construir(turn, &over).send().await.unwrap();
    assert_eq!(busy.status(), 409);

    let (events, ()) = tokio::join!(
        rest(read, stream),
        prdm_server::drain_turns(&setup.config, true)
    );
    assert_eq!(
        events.last(),
        Some(&json!({ "type": "done", "finishReason": "interrupted" }))
    );
    let saved = setup.saved().await;
    assert_eq!(saved.last().unwrap().3.as_deref(), Some("interrupted"));
    // What was reserved and not spent is given back.
    let spent = setup.spent().await;
    assert!((1..10_000).contains(&spent), "{spent}");
    for refused in [
        setup.post("messages", &message),
        setup.construir(turn, &over),
    ] {
        let response = refused.send().await.unwrap();
        assert_eq!(response.status(), 409);
        assert!(response.text().await.unwrap().contains("reiniciando"));
    }
}
