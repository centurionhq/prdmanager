//! The store against a real Postgres; see the top of `tests/auth.rs` for how to run it:
//! `cargo test --test store -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use prdm_server::store::{self, audit, counters, documents, StoreError};
use serde_json::{json, Map, Value};
use sqlx::PgPool;
use uuid::Uuid;

const SEED: &str = "
INSERT INTO organization (id, name, slug, \"createdAt\")
  VALUES ('o1', 'One', 'one', now()), ('o2', 'Two', 'two', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001'),
  ('00000000-0000-0000-0000-000000000002', 'o2', 'p', 'P', 'prj_0000000000000002');
";
const ONE: Uuid = Uuid::from_u128(1);
const TWO: Uuid = Uuid::from_u128(2);

fn new_document(project: Uuid, doc_id: &str) -> documents::NewDocument<'_> {
    documents::NewDocument {
        project,
        doc_id,
        kind: "BC",
        title: "Caso",
        source_path: "docs/bc.md",
        origin: "collab",
        workflow_state: "draft",
        published: None,
        created_by: None,
    }
}

fn new_version<'a>(
    document: Uuid,
    frontmatter: &'a Map<String, Value>,
    text: &'a str,
) -> documents::NewVersion<'a> {
    documents::NewVersion {
        document,
        reason: "engine_write",
        rendered_markdown: text,
        frontmatter,
        content_hash: "h",
        contributors: &[],
        created_by: None,
    }
}

fn entry(project: Uuid) -> audit::Entry {
    audit::Entry {
        project_id: Some(project),
        actor_type: "user".into(),
        actor_id: "u".into(),
        action: "document.create".into(),
        target: "BC-001".into(),
        ..audit::Entry::default()
    }
}

async fn count(pool: &PgPool, org: &str, table: &str) -> i64 {
    let mut tx = store::tenant(pool, org).await.unwrap();
    sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
        .fetch_one(&mut *tx)
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn documents_versions_and_counters_hold_together() {
    let pool = postgres::database(SEED).await;
    let mut tx = store::tenant(&pool, "o1").await.unwrap();

    counters::seed_at_least(&mut tx, ONE, "BC", 7)
        .await
        .unwrap();
    counters::seed_at_least(&mut tx, ONE, "BC", 3)
        .await
        .unwrap();
    let id = counters::next_doc_id(&mut tx, ONE, "BC").await.unwrap();
    assert_eq!(id, "BC-008");
    assert_eq!(counters::last_ids(&mut tx, ONE).await.unwrap(), ["BC-008"]);

    let row = documents::insert(&mut tx, new_document(ONE, &id))
        .await
        .unwrap();
    let fields = json!({"id": id}).as_object().unwrap().clone();
    let (_, first) = documents::add_version(&mut tx, new_version(row, &fields, "a"))
        .await
        .unwrap();
    let (version, second) = documents::add_version(&mut tx, new_version(row, &fields, "b"))
        .await
        .unwrap();
    assert_eq!((first, second), (1, 2));
    let latest = documents::latest_version(&mut tx, row)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(latest.rendered_markdown, "b");

    assert!(
        !documents::transition(&mut tx, ONE, &id, "published", "archived")
            .await
            .unwrap()
    );
    assert!(
        documents::transition(&mut tx, ONE, &id, "draft", "published")
            .await
            .unwrap()
    );
    documents::set_content(&mut tx, row, "b", "h", version)
        .await
        .unwrap();
    let patch = json!({"informs": ["BC-001"]});
    documents::queue_patch(&mut tx, row, patch.as_object().unwrap())
        .await
        .unwrap();
    let found = documents::find(&mut tx, ONE, &id).await.unwrap().unwrap();
    assert_eq!(found.workflow_state, "published");
    assert_eq!(found.published_raw.as_deref(), Some("b"));
    assert_eq!(
        found.pending_editable_patch.unwrap().0["informs"],
        patch["informs"]
    );

    let mut secret = entry(ONE);
    secret.metadata.insert("token".into(), json!("x"));
    let refused = audit::record(&mut tx, &secret).await.unwrap_err();
    assert!(matches!(refused, StoreError::Refused(_)));
    audit::record(&mut tx, &entry(ONE)).await.unwrap();
    tx.commit().await.unwrap();
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn an_organization_neither_reads_nor_writes_the_rows_of_another() {
    let pool = postgres::database(SEED).await;
    let mut tx = store::tenant(&pool, "o1").await.unwrap();
    counters::next_doc_id(&mut tx, ONE, "BC").await.unwrap();
    let row = documents::insert(&mut tx, new_document(ONE, "BC-001"))
        .await
        .unwrap();
    let fields = Map::new();
    documents::add_version(&mut tx, new_version(row, &fields, "a"))
        .await
        .unwrap();
    audit::record(&mut tx, &entry(ONE)).await.unwrap();
    tx.commit().await.unwrap();

    let mut other = store::tenant(&pool, "o2").await.unwrap();
    assert!(documents::list(&mut other, ONE).await.unwrap().is_empty());
    assert!(documents::find(&mut other, ONE, "BC-001")
        .await
        .unwrap()
        .is_none());
    assert!(documents::latest_version(&mut other, row)
        .await
        .unwrap()
        .is_none());
    assert!(counters::last_ids(&mut other, ONE)
        .await
        .unwrap()
        .is_empty());
    assert!(
        !documents::transition(&mut other, ONE, "BC-001", "draft", "archived")
            .await
            .unwrap()
    );
    drop(other);
    for table in ["documents", "document_versions", "id_counters", "audit_log"] {
        assert_eq!(count(&pool, "o1", table).await, 1, "{table}");
        assert_eq!(count(&pool, "o2", table).await, 0, "{table}");
    }

    // Each of these fails, and leaves its transaction aborted: one for each.
    for project in [ONE, TWO] {
        let mut other = store::tenant(&pool, "o2").await.unwrap();
        if project == ONE {
            assert!(counters::next_doc_id(&mut other, ONE, "BC").await.is_err());
        } else {
            assert!(
                documents::add_version(&mut other, new_version(row, &fields, "x"))
                    .await
                    .is_err()
            );
        }
    }
    let mut other = store::tenant(&pool, "o2").await.unwrap();
    assert!(documents::insert(&mut other, new_document(ONE, "BC-002"))
        .await
        .is_err());
    let mut other = store::tenant(&pool, "o2").await.unwrap();
    assert!(audit::record(&mut other, &entry(ONE)).await.is_err());
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn the_locks_are_the_ones_node_takes() {
    let pool = postgres::database(SEED).await;
    let mut holder = store::tenant(&pool, "o1").await.unwrap();
    store::lock_project(&mut holder, ONE).await.unwrap();
    store::lock_document(&mut holder, TWO).await.unwrap();
    store::lock_projection(&mut holder, TWO).await.unwrap();

    // The statements of `pg-project-engine.ts` and `doc-update-writer.ts`, from another connection.
    let free = |id: Uuid, salt: i64| {
        let pool = pool.clone();
        async move {
            let mut tx = pool.begin().await.unwrap();
            sqlx::query_scalar::<_, bool>(
                "SELECT pg_try_advisory_xact_lock(hashtextextended($1::text, $2))",
            )
            .bind(id.to_string())
            .bind(salt)
            .fetch_one(&mut *tx)
            .await
            .unwrap()
        }
    };
    assert!(!free(ONE, 0).await);
    assert!(free(ONE, 1).await);
    assert!(!free(TWO, 0x5044_5530).await);
    assert!(!free(TWO, 1).await);
    store::unlock_projection(&mut holder, TWO).await.unwrap();
    assert!(free(TWO, 1).await);
}
