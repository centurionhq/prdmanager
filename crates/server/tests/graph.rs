//! The graph the engine publishes; see the top of `tests/engine.rs`. `fixtures/graph.json` is the one Node published
//! from the same rows, recorded before it was deleted (WO-1367). It also needs `PRDM_TEST_FALKOR_URL` (`redis://:password@127.0.0.1:port`).

#[path = "support/postgres.rs"]
mod postgres;
#[path = "support/project.rs"]
mod project;

use prdm_server::{
    engine::{self, EngineTx},
    store::{self, graph::GraphPublisher},
};
use redis::aio::MultiplexedConnection;
use serde_json::json;
use sqlx::PgPool;

fn url() -> String {
    std::env::var("PRDM_TEST_FALKOR_URL").expect("PRDM_TEST_FALKOR_URL is not set")
}

async fn falkor() -> MultiplexedConnection {
    let client = redis::Client::open(url()).unwrap();
    client.get_multiplexed_async_connection().await.unwrap()
}

/// The rows of a query, as text and sorted.
async fn rows(conn: &mut MultiplexedConnection, key: &str, query: &str) -> Vec<String> {
    let reply: redis::Value = redis::cmd("GRAPH.RO_QUERY")
        .arg(key)
        .arg(query)
        .query_async(conn)
        .await
        .unwrap();
    let redis::Value::Array(mut parts) = reply else {
        panic!("not a reply: {reply:?}");
    };
    let redis::Value::Array(rows) = parts.swap_remove(1) else {
        panic!("no rows");
    };
    let mut rows: Vec<String> = rows.iter().map(|row| format!("{row:?}")).collect();
    rows.sort();
    rows
}

/// Every node, edge, property, index and constraint; all but when the project was written.
async fn dump(conn: &mut MultiplexedConnection, key: &str) -> Vec<Vec<String>> {
    let queries = [
        "MATCH (n) UNWIND keys(n) AS k WITH n, k WHERE k <> 'updated_at' \
         RETURN labels(n), coalesce(n.ref, n.id), k, n[k]",
        "MATCH (a)-[r]->(b) RETURN coalesce(a.ref, a.id), type(r), coalesce(b.ref, b.id), \
         r.review_needed, r.status, r.reason, size(keys(r))",
        "CALL db.indexes() YIELD label, properties, types, status RETURN label, properties, types, status",
        "CALL db.constraints() YIELD type, label, properties, status RETURN type, label, properties, status",
    ];
    let mut dump = Vec::new();
    for query in queries {
        dump.push(rows(conn, key, query).await);
    }
    dump
}

async fn flags(pool: &PgPool) -> (bool, i64) {
    let mut tx = store::tenant(pool, "o1").await.unwrap();
    sqlx::query_as("SELECT graph_dirty, graph_version FROM projects")
        .fetch_one(&mut *tx)
        .await
        .unwrap()
}

/// Past one batch, and with what a query cannot carry.
const MORE: &str = r#"
INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
SELECT 'o1', '00000000-0000-0000-0000-000000000001', id, 'ART', id, 'docs/' || id || '.md', 'generated', 'published',
  format(E'---\nid: %s\ntype: ART\ntitle: "%s"\nroot: true\n---\n\nx\n', id, id)
FROM (SELECT 'ART-' || (100 + n) AS id FROM generate_series(1, 600) n) more;
INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state, published_raw)
VALUES ('o1', '00000000-0000-0000-0000-000000000001', 'FB-002', 'FB', 'x', 'docs/FB-002.md', 'generated', 'published',
  E'---\nid: FB-002\ntype: FB\ntitle: x\nsource: call\nroot: true\ncustomer: "a\\0b \\"c\\" \\\\d\\ne"\n---\n\n''{x}'' $y\n');
"#;

#[tokio::test]
#[ignore = "needs a throwaway Postgres and FalkorDB, see the top of this file"]
async fn publishes_the_graph_node_published() {
    let (pool, _) = postgres::database_with_url(project::SEED).await;
    let seeded = project::seed(&pool).await;
    let mut tx = store::tenant(&pool, "o1").await.unwrap();
    sqlx::raw_sql(MORE).execute(&mut *tx).await.unwrap();
    tx.commit().await.unwrap();

    let graph = GraphPublisher::new(&url(), Some(format!("rust{}", std::process::id()))).unwrap();
    engine::republish(&pool, &graph, &seeded).await.unwrap();

    let mut conn = falkor().await;
    let key = graph.key(&seeded.graph_project_id);
    let published = dump(&mut conn, &key).await;
    // The 600 generated artifacts are alike: the record keeps the first, the last and how many rows there were.
    let generated = |row: &&String| {
        row.split("ART-").nth(1).is_some_and(|rest| {
            matches!(rest.get(..3), Some(id) if id.parse::<u16>().is_ok() && !["001", "101", "700"].contains(&id))
        })
    };
    let node: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/graph.json")).unwrap();
    let counts: Vec<usize> = published.iter().map(Vec::len).collect();
    let kept: Vec<Vec<&String>> = published
        .iter()
        .map(|rows| rows.iter().filter(|row| !generated(row)).collect())
        .collect();
    assert!(counts.iter().all(|count| *count > 0));
    assert_eq!(serde_json::json!(counts), node["counts"]);
    assert_eq!(serde_json::json!(kept), node["rows"]);
    for kind in [
        "ASSIGNED_TO",
        "GOVERNED_BY",
        "RESOLVES",
        "ARCHITECTS",
        "BELONGS_TO",
    ] {
        assert!(published[1].iter().any(|row| row.contains(kind)), "{kind}");
    }
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres and FalkorDB, see the top of this file"]
async fn a_commit_publishes_and_clears_the_flag_and_a_foreign_graph_stays() {
    let (pool, _) = postgres::database_with_url(project::SEED).await;
    let seeded = project::seed(&pool).await;
    let (dirty, version) = flags(&pool).await;
    assert!(dirty);
    let namespace = format!("flags{}", std::process::id());
    let graph = GraphPublisher::new(&url(), Some(namespace)).unwrap();
    let key = graph.key(&seeded.graph_project_id);
    let mut conn = falkor().await;

    let mut tx = EngineTx::begin(&pool, seeded.clone()).await.unwrap();
    tx.update_document("WO-002", json!({"status": "done"}).as_object().unwrap())
        .await
        .unwrap();
    tx.commit(Some(&graph)).await.unwrap();
    assert_eq!(flags(&pool).await, (false, version + 1));
    let status = "MATCH (n:WorkOrder {id: 'WO-002'}) RETURN n.status";
    assert!(format!("{:?}", rows(&mut conn, &key, status).await).contains("done"));
    assert!(!engine::project_if_dirty(&pool, &graph, &seeded)
        .await
        .unwrap());

    // Two publications of one graph at once: the one whose watch breaks writes again.
    let mut tx = store::tenant(&pool, "o1").await.unwrap();
    let snapshot = engine::snapshot(&mut tx, &seeded).await.unwrap();
    drop(tx);
    let (first, second) = tokio::join!(
        graph.publish(&seeded, &snapshot),
        graph.publish(&seeded, &snapshot)
    );
    first.unwrap();
    second.unwrap();

    let _: redis::Value = redis::cmd("GRAPH.QUERY")
        .arg(&key)
        .arg("MATCH (p:Project) SET p.root_fingerprint = 'otro'")
        .query_async(&mut conn)
        .await
        .unwrap();
    let refused = graph.publish(&seeded, &snapshot).await.unwrap_err();
    assert!(
        refused.to_string().contains("is bound to otro"),
        "{refused}"
    );
    let left: Vec<String> = redis::cmd("KEYS")
        .arg(format!("{key}*"))
        .query_async(&mut conn)
        .await
        .unwrap();
    assert_eq!(left, std::slice::from_ref(&key));
    let ttl: i64 = redis::cmd("PTTL")
        .arg(&key)
        .query_async(&mut conn)
        .await
        .unwrap();
    assert_eq!(ttl, -1);

    // What cannot be published stays dirty.
    let mut tx = EngineTx::begin(&pool, seeded.clone()).await.unwrap();
    tx.update_document("WO-002", json!({"status": "pending"}).as_object().unwrap())
        .await
        .unwrap();
    tx.commit(Some(&graph)).await.unwrap();
    assert!(flags(&pool).await.0);
}
