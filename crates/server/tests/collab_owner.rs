//! WO-1345: who writes the collaborative state. Needs a throwaway Postgres, see `tests/auth.rs`.

#[path = "support/postgres.rs"]
mod postgres;

use prdm_server::{collab::store, store::documents};
use serde_json::{json, Map};
use uuid::Uuid;

const DOCUMENT: Uuid = Uuid::from_u128(10);

const SEED: &str = r#"
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id)
  VALUES ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001');
INSERT INTO documents (id, org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state)
  VALUES ('00000000-0000-0000-0000-00000000000a', 'o1', '00000000-0000-0000-0000-000000000001',
          'PRD-001', 'PRD', 'T', 'docs/prd/PRD-001.md', 'collab', 'draft');
"#;

#[tokio::test]
#[ignore = "needs a throwaway Postgres"]
async fn rust_writes_state_only_as_owner_and_leaves_patches_under_either() {
    let (app, url) = postgres::database_with_url(SEED).await;
    let owner_url = std::env::var("PRDM_TEST_OWNER_URL").unwrap();
    let (server, _) = owner_url.rsplit_once('/').unwrap();
    let database = url.rsplit_once('/').unwrap().1;
    let owner = sqlx::PgPool::connect(&format!("{server}/{database}"))
        .await
        .unwrap();
    let switch = |to: &'static str| {
        let owner = owner.clone();
        async move {
            sqlx::query("SELECT collab_switch_owner($1)")
                .bind(to)
                .execute(&owner)
                .await
                .map(drop)
        }
    };
    let patch = Map::from_iter([("status".to_owned(), json!("x"))]);

    let mut tx = prdm_server::store::tenant(&app, "o1").await.unwrap();
    let refused = store::assert_rust_owner(&mut tx).await.unwrap_err();
    assert!(refused.to_string().contains("owned by node"), "{refused}");
    drop(tx);

    for to in ["node", "rust"] {
        switch(to).await.unwrap();
        let mut tx = prdm_server::store::tenant(&app, "o1").await.unwrap();
        documents::queue_patch(&mut tx, DOCUMENT, &patch)
            .await
            .unwrap();
        // The owner holds still while the write is under way.
        let other = if to == "node" { "rust" } else { "node" };
        let switching = tokio::spawn(switch(other));
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert!(!switching.is_finished());
        tx.commit().await.unwrap();
        switching.await.unwrap().unwrap();
    }

    switch("rust").await.unwrap();
    let mut tx = prdm_server::store::tenant(&app, "o1").await.unwrap();
    store::assert_rust_owner(&mut tx).await.unwrap();
}
