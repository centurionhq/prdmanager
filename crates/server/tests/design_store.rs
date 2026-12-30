//! The design store and the design systems against a real Postgres; see `tests/auth.rs` for the
//! variables: `cargo test --test design_store -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use std::{collections::BTreeSet, sync::Arc};

use prdm_server::design::{
    systems::{self, SystemDraft},
    Author, DesignError, DesignErrorCode as Code, DesignStore, NewDesign, Origin, Patch, Screens,
    Touched,
};
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES ('u', 'Ana', 'a@example.test', now(), now());
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now()), ('o2', 'Two', 'two', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001');
"#;
const PROJECT: Uuid = Uuid::from_u128(1);

/// A screen is a list of `id=content` lines: the rules of real HTML are not the store's.
struct Lines;

fn lines(content: Option<&str>) -> impl Iterator<Item = (&str, &str)> {
    content
        .into_iter()
        .flat_map(str::lines)
        .filter_map(|line| line.split_once('='))
}

impl Screens for Lines {
    fn assign_ids(&self, content: &str, _: Option<&str>) -> Option<String> {
        Some(content.to_owned())
    }
    fn element_ids(&self, content: &str) -> Vec<String> {
        lines(Some(content)).map(|(id, _)| id.to_owned()).collect()
    }
    fn changed(&self, before: Option<&str>, after: Option<&str>, ids: &[&str]) -> Vec<Touched> {
        let of = |content, id: &str| {
            lines(content)
                .find(|(found, _)| *found == id)
                .map(|(_, v)| v)
        };
        ids.iter()
            .filter(|id| of(before, id).is_some() && of(before, id) != of(after, id))
            .map(|id| Touched::new(id, "div"))
            .collect()
    }
    fn repeated(&self, _: Option<&str>, _: &str, _: &[&str]) -> Vec<Touched> {
        Vec::new()
    }
    fn embedded_images(&self, content: &str, _: &str) -> BTreeSet<String> {
        lines(Some(content))
            .filter(|(_, value)| value.starts_with("assets/"))
            .map(|(_, value)| value.to_owned())
            .collect()
    }
}

fn author() -> Author {
    Author::new("u", Origin::Agent, "asked")
}

fn code<T: std::fmt::Debug>(result: Result<T, DesignError>) -> Code {
    result.unwrap_err().code()
}

async fn setup() -> (PgPool, DesignStore, Uuid) {
    let pool = postgres::database(SEED).await;
    let store = DesignStore::new(pool.clone(), "o1", Arc::new(Lines));
    let design = store
        .create(NewDesign::new(PROJECT, "T", "web_prototype", "u"))
        .await
        .unwrap();
    (pool, store, design)
}

#[tokio::test]
#[ignore = "needs Postgres"]
#[allow(clippy::too_many_lines)] // one story, told in order
async fn writes_are_versioned_and_each_makes_a_revision() {
    let (pool, store, design) = setup().await;
    let first = store
        .write_file(design, "index.html", "a=1", None, &author())
        .await
        .unwrap();
    assert_eq!(
        (first.file.version, first.revision, first.file.bytes),
        (1, 1, 3)
    );
    assert_eq!(
        code(
            store
                .write_file(design, "index.html", "a=2", None, &author())
                .await
        ),
        Code::FileExists
    );
    assert_eq!(
        code(
            store
                .write_file(design, "index.html", "a=2", Some(7), &author())
                .await
        ),
        Code::VersionConflict
    );
    assert_eq!(
        code(
            store
                .write_file(design, "../x.html", "", None, &author())
                .await
        ),
        Code::InvalidPath
    );
    assert_eq!(
        code(
            store
                .write_file(design, "x.css", "\0", None, &author())
                .await
        ),
        Code::InvalidContent
    );
    let big = "x".repeat(1024 * 1024 + 1);
    assert_eq!(
        code(
            store
                .write_file(design, "x.css", &big, None, &author())
                .await
        ),
        Code::FileTooLarge
    );
    assert_eq!(
        code(
            store
                .write_file(design, "x.html", "a=assets/1.png", None, &author())
                .await
        ),
        Code::InvalidContent
    );

    let patch = |text: &str| Patch {
        path: "index.html".into(),
        expected_text: text.into(),
        replacement: "2".into(),
        occurrence: None,
    };
    assert_eq!(
        code(store.patch_file(design, &patch("9"), None, &author()).await),
        Code::TextNotFound
    );
    store
        .patch_file(design, &patch("1"), Some(1), &author())
        .await
        .unwrap();
    store
        .append_file(design, "index.html", "\nb=2", None, &author())
        .await
        .unwrap();
    assert_eq!(
        code(store.patch_file(design, &patch("2"), None, &author()).await),
        Code::TextAmbiguous
    );
    assert_eq!(
        store
            .read_file(design, "index.html")
            .await
            .unwrap()
            .unwrap()
            .content,
        "a=2\nb=2"
    );

    assert_eq!(
        code(store.undo(design, "u", 1).await),
        Code::VersionConflict
    );
    assert_eq!(store.undo(design, "u", 3).await.unwrap(), 4);
    assert_eq!(store.undo(design, "u", 4).await.unwrap(), 5);
    assert_eq!(
        store
            .read_file(design, "index.html")
            .await
            .unwrap()
            .unwrap()
            .content,
        "a=1"
    );
    assert_eq!(code(store.undo(design, "u", 5).await), Code::NothingToUndo);
    assert_eq!(store.redo(design, "u", 5).await.unwrap(), 6);
    assert_eq!(
        store
            .read_file(design, "index.html")
            .await
            .unwrap()
            .unwrap()
            .content,
        "a=2"
    );
    assert_eq!(
        store.restore_revision(design, 3, "u", None).await.unwrap(),
        7
    );
    assert_eq!(
        store
            .delete_file(design, "index.html", None, &author())
            .await
            .unwrap(),
        8
    );
    // A version is never given twice, even after a delete.
    let again = store
        .write_file(design, "index.html", "a=1", None, &author())
        .await
        .unwrap();
    assert!(again.file.version > 4);

    let other = DesignStore::new(pool, "o2", Arc::new(Lines));
    assert_eq!(
        code(
            other
                .delete_file(design, "index.html", None, &author())
                .await
        ),
        Code::NotFound
    );
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_locked_element_refuses_the_whole_write() {
    let (_, store, design) = setup().await;
    store
        .write_file(design, "index.html", "a=1\nb=1", None, &author())
        .await
        .unwrap();
    assert_eq!(
        code(store.lock(design, "index.html", "z", "u").await),
        Code::FileNotFound
    );
    store.lock(design, "index.html", "a", "u").await.unwrap();
    store.lock(design, "index.html", "a", "u").await.unwrap();
    assert_eq!(store.list_locks(design).await.unwrap().len(), 1);

    let error = store
        .write_file(design, "index.html", "a=2\nb=1", Some(1), &author())
        .await
        .unwrap_err();
    assert_eq!(error.code(), Code::ElementLocked);
    assert_eq!(
        error.to_string(),
        "locked by a person, so nothing was changed: <div> \"a\" in index.html"
    );
    assert_eq!(
        code(
            store
                .delete_file(design, "index.html", None, &author())
                .await
        ),
        Code::ElementLocked
    );
    assert_eq!(
        store
            .read_file(design, "index.html")
            .await
            .unwrap()
            .unwrap()
            .version,
        1
    );
    store
        .write_file(design, "index.html", "a=1\nb=2", Some(1), &author())
        .await
        .unwrap();

    store.unlock(design, "index.html", "a").await.unwrap();
    assert_eq!(
        code(store.unlock(design, "index.html", "a").await),
        Code::FileNotFound
    );
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn several_files_change_as_one_revision_and_writers_take_turns() {
    let (_, store, design) = setup().await;
    let files = [("a.css", "1"), ("b.css", "1")];
    assert_eq!(
        store
            .replace_files(design, &files, &author())
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        code(
            store
                .edit_files(design, 1, &[("c.css", "1")], &author())
                .await
        ),
        Code::FileNotFound
    );
    assert_eq!(
        code(
            store
                .edit_files(design, 1, &[("a.css", "2"), ("a.css", "3")], &author())
                .await
        ),
        Code::InvalidContent
    );
    let edited = store
        .edit_files(design, 1, &[("a.css", "2"), ("b.css", "2")], &author())
        .await
        .unwrap();
    assert_eq!((edited.0, edited.1.len()), (2, 2));

    // The row of the design serialises the writers: of two against one version, one loses.
    let (x, y, by) = (store.clone(), store.clone(), author());
    let (one, two) = tokio::join!(
        x.write_file(design, "a.css", "x", Some(2), &by),
        y.write_file(design, "a.css", "y", Some(2), &by),
    );
    assert_eq!(usize::from(one.is_ok()) + usize::from(two.is_ok()), 1);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn design_systems_are_append_only_versions() {
    let (pool, ..) = setup().await;
    let draft = |name: &str| SystemDraft {
        document: json!({ "name": name, "category": "c" }),
        name: name.into(),
        category: "c".into(),
    };
    let made = systems::create(
        &pool,
        "o1",
        PROJECT,
        &draft("A"),
        &json!({"kind": "blank"}),
        "u",
    )
    .await
    .unwrap();
    assert_eq!((made.version, made.approved_version), (1, None));
    let saved = systems::save(&pool, "o1", PROJECT, made.id, 1, &draft("B"), "u")
        .await
        .unwrap()
        .unwrap();
    assert_eq!((saved.version, saved.name.as_str()), (2, "B"));
    let stale = systems::save(&pool, "o1", PROJECT, made.id, 1, &draft("C"), "u").await;
    assert_eq!(code(stale), Code::VersionConflict);
    let approved = systems::approve(&pool, "o1", PROJECT, made.id, 2, "u")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(approved.approved_version, Some(2));
    assert_eq!(
        systems::document(&pool, "o1", PROJECT, made.id, 1)
            .await
            .unwrap()
            .unwrap()["name"],
        "A"
    );
    assert_eq!(systems::list(&pool, "o1", PROJECT).await.unwrap().len(), 1);
    assert_eq!(
        systems::active_id(&pool, "o1", PROJECT).await.unwrap(),
        None
    );
    systems::set_active(&pool, "o1", PROJECT, &made.id.to_string(), "u")
        .await
        .unwrap();
    assert_eq!(
        systems::active_id(&pool, "o1", PROJECT).await.unwrap(),
        Some(made.id.to_string())
    );
    assert!(systems::find(&pool, "o2", PROJECT, made.id)
        .await
        .unwrap()
        .is_none());
}
