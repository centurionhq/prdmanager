//! The reads of `graph_reads.rs` against a real Postgres and `FalkorDB`, see the top of `tests/engine.rs`; it also
//! needs `PRDM_TEST_FALKOR_PORT` and `PRDM_TEST_FALKOR_PASSWORD`.

mod support;

#[path = "support/postgres.rs"]
mod postgres;
#[path = "support/project.rs"]
mod project;

use prdm_server::{
    auth::{CookieMode, Cookies},
    engine::{self, EngineTx},
    store::graph::GraphPublisher,
};
use serde_json::{json, Value};

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const TOKEN: &str = "token-of-ana-0000000000000000000";
const PEOPLE: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt")
  VALUES ('u', 'Ana', 'u@example.test', now(), now());
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  VALUES ('s', 'token-of-ana-0000000000000000000', 'u', now() + interval '1 day', now(), now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ('m1', 'o1', 'u', 'owner', now());
"#;
const ORDER_FIELDS: [&str; 6] = [
    "assignedTo",
    "archiveReason",
    "completedAt",
    "archivedAt",
    "resolvedBy",
    "commitEvidence",
];
const SHA: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

fn var(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"))
}

fn node<'a>(body: &'a Value, id: &str) -> &'a Value {
    let nodes = body["nodes"].as_array().unwrap();
    nodes.iter().find(|node| node["ref"] == id).unwrap()
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres and FalkorDB, see the top of this file"]
async fn the_orders_branch_says_who_did_each_work_order_and_how_it_ended() {
    let seed = format!("{}{PEOPLE}", project::SEED);
    let (pool, database) = postgres::database_with_url(&seed).await;
    let project = project::seed(&pool).await;
    let mut tx = EngineTx::begin(&pool, project.clone()).await.unwrap();
    for (id, fields) in [
        (
            "WO-001",
            json!({ "completed_at": "2026-02-03T04:05:06Z", "resolved_by": [SHA],
                    "commit_evidence": "declarada" }),
        ),
        (
            "WO-002",
            json!({ "status": "archived", "archive_category": "descartada", "archive_reason": "no va",
                    "archived_at": "2026-02-04T04:05:06Z" }),
        ),
    ] {
        tx.update_document(id, fields.as_object().unwrap())
            .await
            .unwrap();
    }
    tx.commit(None).await.unwrap();

    let (port, password) = (
        var("PRDM_TEST_FALKOR_PORT"),
        var("PRDM_TEST_FALKOR_PASSWORD"),
    );
    let namespace = format!("{}_reads{}", var("PRDM_TEST_RUN"), std::process::id());
    let graph = format!("redis://:{password}@127.0.0.1:{port}");
    let publisher = GraphPublisher::new(&graph, Some(namespace.clone())).unwrap();
    engine::republish(&pool, &publisher, &project)
        .await
        .unwrap();

    let config = prdm_server::config::Config::from_vars(|name| {
        Some(match name {
            "DATABASE_URL" => database.clone(),
            "BETTER_AUTH_SECRET" => SECRET.into(),
            "PRDM_PUBLIC_URL" => "http://localhost:4601".into(),
            "FALKORDB_PASSWORD" => password.clone(),
            "PRDM_FALKORDB_PORT" => port.clone(),
            "FALKORDB_GRAPH_NAMESPACE" => namespace.clone(),
            _ => return None,
        })
    })
    .unwrap();
    let gateway = support::serve(prdm_server::app(&config)).await;
    let cookie = Cookies::new(SECRET, CookieMode::Http)
        .signed_in(TOKEN, false)
        .remove(0);
    let cookie = cookie.split(';').next().unwrap().to_owned();
    let get = |path: &str| {
        let url = format!("http://{gateway}/api/app/organizations/one/projects/p/graph/{path}");
        let request = reqwest::Client::new()
            .get(url)
            .header("cookie", cookie.clone());
        async move {
            let response = request.send().await.unwrap();
            assert_eq!(response.status(), 200);
            serde_json::from_str::<Value>(&response.text().await.unwrap()).unwrap()
        }
    };
    let fields = |body: &Value, id: &str| ORDER_FIELDS.map(|field| node(body, id)[field].clone());

    let orders = get("branch/FR-001?scope=orders").await;
    let done = [
        json!("agent:uno"),
        Value::Null,
        json!("2026-02-03T04:05:06Z"),
        Value::Null,
        json!([SHA]),
        json!("declarada"),
    ];
    let archived = [
        Value::Null,
        json!("no va"),
        Value::Null,
        json!("2026-02-04T04:05:06Z"),
        json!([]),
        Value::Null,
    ];
    assert_eq!(fields(&orders, "WO-001"), done);
    assert_eq!(fields(&orders, "WO-002"), archived);
    for name in ORDER_FIELDS {
        assert!(node(&orders, "WO-002").get(name).is_some(), "{name}");
        assert!(node(&orders, "SDD-001").get(name).is_none(), "{name}");
    }
    // Also when the work order is where the walk starts.
    let own = get("branch/WO-001?scope=orders").await;
    assert_eq!(fields(&own, "WO-001"), done);

    for path in ["branch/FR-001", "full"] {
        let body = get(path).await;
        for name in ORDER_FIELDS {
            assert!(node(&body, "WO-001").get(name).is_none(), "{path} {name}");
        }
    }
    let tree = get("tree").await.to_string();
    for name in ORDER_FIELDS {
        assert!(!tree.contains(name), "tree {name}");
    }
}
