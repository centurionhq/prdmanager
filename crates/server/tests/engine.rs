//! The engine against a real Postgres, next to Node's over the same rows; see the top of
//! `tests/auth.rs`, run `npm run typecheck` once, then `cargo test --test engine -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;
#[path = "support/project.rs"]
mod project;

use prdm_server::engine::{self, EngineTx};
use prdm_server::store;
use serde_json::{json, Value};
use sqlx::PgPool;

/// What a refresh leaves behind.
async fn written(pool: &PgPool) -> Value {
    let mut tx = store::tenant(pool, "o1").await.unwrap();
    sqlx::query_scalar(
        "SELECT jsonb_build_object( \
          'documents', (SELECT jsonb_agg(jsonb_build_array(doc_id, published_raw, published_content_hash, workflow_state) ORDER BY doc_id) FROM documents), \
          'versions', (SELECT count(*) FROM document_versions), \
          'baseline', (SELECT baseline FROM project_baselines), \
          'report', (SELECT last_report FROM project_code_state), \
          'version', (SELECT graph_version FROM projects))",
    )
    .fetch_one(&mut *tx)
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn inspect_and_refresh_answer_and_write_what_node_does() {
    let (ours, ours_url) = postgres::database_with_url(project::SEED).await;
    let (theirs, theirs_url) = postgres::database_with_url(project::SEED).await;
    let seeded = project::seed(&ours).await;
    project::seed(&theirs).await;
    let node = |mode: &str, url: &str| -> Value {
        let id = project::PROJECT.to_string();
        serde_json::from_str(&project::node(&[mode, url, "o1", &id])).unwrap()
    };

    let mut tx = store::tenant(&ours, "o1").await.unwrap();
    let inspected = json!(engine::inspect(&mut tx, &seeded).await.unwrap());
    drop(tx);
    assert_eq!(inspected, node("inspect", &ours_url));
    for kind in ["awaiting_ci_report", "landed_but_open", "code_out_of_sync"] {
        assert!(inspected.to_string().contains(kind), "{kind}");
    }

    let mut tx = EngineTx::begin(&ours, seeded).await.unwrap();
    let report = json!(engine::refresh(&mut tx).await.unwrap());
    assert!(tx.commit(None).await.unwrap().is_empty());
    assert_eq!(report, node("refresh", &theirs_url));
    assert_eq!(report["workOrderUpdates"][0]["to"], "out_of_sync");
    assert_eq!(written(&ours).await, written(&theirs).await);
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn a_write_that_is_not_committed_leaves_nothing_and_a_collab_one_waits() {
    let (pool, _) = postgres::database_with_url(project::SEED).await;
    let seeded = project::seed(&pool).await;
    let before = written(&pool).await;

    let mut tx = EngineTx::begin(&pool, seeded.clone()).await.unwrap();
    engine::refresh(&mut tx).await.unwrap();
    drop(tx);
    assert_eq!(written(&pool).await, before);

    let mut tx = store::tenant(&pool, "o1").await.unwrap();
    sqlx::query("UPDATE documents SET origin = 'collab' WHERE doc_id = 'FB-001'")
        .execute(&mut *tx)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let mut tx = EngineTx::begin(&pool, seeded).await.unwrap();
    let fields = json!({"informs": ["FR-001"], "closed_by": "dev:ana"});
    let doc = tx
        .update_document("FB-001", fields.as_object().unwrap())
        .await
        .unwrap();
    assert_eq!(doc.text("status"), Some("new"));
    assert!(tx
        .read_commit("abcdef2")
        .await
        .unwrap()
        .unwrap()
        .trust
        .is_some());
    assert!(tx.read_commit("nada").await.unwrap().is_none());
    let taken = tx
        .create_document("docs/x.md", "---\nid: BC-001\ntype: BC\ntitle: x\n---\n")
        .await
        .unwrap_err();
    assert_eq!(taken.to_string(), "document BC-001 already exists");
    let syncs = tx.commit(None).await.unwrap();
    assert_eq!(json!(syncs[0].fields), json!({"closed_by": "dev:ana"}));

    let mut tx = store::tenant(&pool, "o1").await.unwrap();
    let row = store::documents::find(&mut tx, project::PROJECT, "FB-001")
        .await
        .unwrap()
        .unwrap();
    assert!(row
        .published_raw
        .unwrap()
        .contains("closed_by: \"dev:ana\""));
    assert_eq!(
        json!(row.pending_editable_patch.unwrap().0),
        json!({"informs": ["FR-001"]})
    );
}
