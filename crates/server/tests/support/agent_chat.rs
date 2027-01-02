//! A gateway with its databases and a fake model, for the tests of both chats.

use std::{
    collections::VecDeque,
    convert::Infallible,
    net::SocketAddr,
    sync::{Arc, Mutex, OnceLock},
};

use crate::{postgres, project, support};
use axum::{
    body::{Body, Bytes},
    extract::State,
    http::HeaderMap,
    routing::post,
    Router,
};
use futures_util::StreamExt;
use prdm_server::{
    auth::{issue_csrf, CookieMode, Cookies},
    engine,
    store::graph::GraphPublisher,
};
use serde_json::{json, Value};
use sqlx::PgPool;
use yrs::{Doc, Map, ReadTxn, StateVector, Text, Transact};

pub const SECRET: &str = "test-secret-test-secret-test-secret-0001";
pub const BODY: &str = "## Alcance\n\nñandú 😀 texto viejo y texto viejo.\n";

pub const PEOPLE: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES ('u1', 'Ana', 'ana@example.test', now(), now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ('m1', 'o1', 'u1', 'owner', now());
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  VALUES ('s1', 'token-of-ana-0000000000000000000', 'u1', now() + interval '1 day', now(), now());
"#;

/// What the fake model answers to one call.
pub enum Reply {
    Calls(Vec<(&'static str, Value)>),
    Text(&'static str),
    /// Says a word and then nothing.
    Hang,
    /// Runs the SQL, as someone else would meanwhile, and then calls the tools.
    After(&'static str, Vec<(&'static str, Value)>),
}

#[derive(Clone, Default)]
pub struct Model {
    /// The database of the run, for [`Reply::After`].
    pub database: Arc<OnceLock<PgPool>>,
    pub replies: Arc<Mutex<VecDeque<Reply>>>,
    pub asked: Arc<Mutex<Vec<Value>>>,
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
    let reply = match reply.unwrap_or(Reply::Text("fin")) {
        Reply::After(sql, calls) => {
            let database = model.database.get().unwrap();
            sqlx::raw_sql(sql).execute(database).await.unwrap();
            Reply::Calls(calls)
        }
        reply => reply,
    };
    let (delta, finish) = match reply {
        Reply::After(..) => unreachable!("already run"),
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
pub struct Setup {
    pub gateway: SocketAddr,
    pub pool: PgPool,
    pub model: Model,
    pub cookie: String,
    pub csrf: String,
    pub config: prdm_server::config::Config,
}

pub async fn setup(extra: &[(&str, &str)]) -> Setup {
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
    model.database.set(owner.clone()).unwrap();
    let fake = support::serve(
        Router::new()
            .route("/chat/completions", post(complete))
            .with_state(model.clone()),
    )
    .await;
    let vars: Vec<(String, String)> = [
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

pub async fn write_working_copy(pool: &PgPool, doc_id: &str) {
    write_body(pool, doc_id, BODY).await;
}

pub async fn write_body(pool: &PgPool, doc_id: &str, text: &str) {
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
    body.insert(&mut txn, 0, text);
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
    pub fn post(&self, path: &str, body: &Value) -> reqwest::RequestBuilder {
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
    pub fn construir(&self, path: &str, body: &Value) -> reqwest::RequestBuilder {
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

    pub async fn made(&self, path: &str, body: &Value) -> (u16, Value) {
        let response = self.construir(path, body).send().await.unwrap();
        let status = response.status().as_u16();
        let text = response.text().await.unwrap();
        (status, serde_json::from_str(&text).unwrap_or(json!(text)))
    }

    pub fn say(&self, replies: Vec<Reply>) {
        self.model.replies.lock().unwrap().extend(replies);
    }

    pub async fn saved(&self) -> Vec<(String, String, Option<String>, Option<String>)> {
        sqlx::query_as(
            "SELECT role::text, content, tool_name, finish_reason FROM agent_messages ORDER BY seq",
        )
        .fetch_all(&self.pool)
        .await
        .unwrap()
    }

    pub async fn spent(&self) -> i64 {
        sqlx::query_scalar("SELECT coalesce(sum(total_tokens), 0)::bigint FROM llm_usage")
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

/// The events of a whole stream.
pub fn events(stream: &str) -> Vec<Value> {
    stream
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .map(|data| serde_json::from_str(data).unwrap())
        .collect()
}
