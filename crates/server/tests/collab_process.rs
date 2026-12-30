//! WO-1348: the `prdm-collab` process behind the gateway, with the app's own `@hocuspocus/provider`: what
//! it loads and stores, and that neither killing it nor stopping it loses an acknowledged edit. Needs a
//! throwaway Postgres (see `tests/auth.rs`), `node` and the repository's `node_modules` (`npm ci`).

mod support;

#[path = "support/postgres.rs"]
mod postgres;

use std::{process::Stdio, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use prdm_server::{auth::session_cookie_name, config::Config};
use serde_json::{json, Value};
use sha2::Sha256;
use sqlx::PgPool;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    process::{Child, Command},
};

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const ORIGIN: &str = "https://app.example.test";

/// Document `a` has only a version; `c` has a version and a write of the engine waiting.
const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt")
  SELECT u, initcap(u), u || '@example.test', now(), now()
  FROM unnest(ARRAY['editor', 'second', 'viewer']) u;
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  SELECT id, 'token-' || id, id, now() + interval '1 day', now(), now() FROM "user";
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES
  ('m1', 'o1', 'editor', 'member', now()), ('m2', 'o1', 'second', 'member', now()),
  ('m3', 'o1', 'viewer', 'member', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id)
  VALUES ('00000000-0000-4000-8000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001');
INSERT INTO project_members (project_id, user_id, org_id, role)
  SELECT '00000000-0000-4000-8000-000000000001', u, 'o1', r::project_role
  FROM (VALUES ('editor', 'editor'), ('second', 'editor'), ('viewer', 'viewer')) v(u, r);
INSERT INTO documents (id, org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state,
                       pending_editable_patch)
  SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid, 'o1',
         '00000000-0000-4000-8000-000000000001', 'PRD-00' || i, 'PRD', 'Semilla',
         'docs/prd/PRD-00' || i || '.md', 'collab', 'draft', p::jsonb
  FROM (VALUES ('a', 1, NULL), ('c', 3, '{"status": "approved", "nested": {"x": 1}}')) v(n, i, p);
INSERT INTO document_versions (org_id, document_id, version_no, reason, rendered_markdown, frontmatter,
                               content_hash, contributors)
  SELECT 'o1', id, 1, 'manual', E'---\nid: ' || doc_id
         || E'\ntype: PRD\ntitle: Semilla\nstatus: draft\n---\nsemilla\n', '{}', 'h', '{}'
  FROM documents;
SELECT collab_switch_owner('rust');
"#;

fn cookie(user: &str) -> String {
    let token = format!("token-{user}");
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(token.as_bytes());
    let signature = STANDARD.encode(mac.finalize().into_bytes());
    let name = session_cookie_name(None, ORIGIN);
    format!("{name}={token}.{signature}")
}

/// Starts `prdm-collab` and waits until it listens.
async fn start(database: &str, port: u16) -> Child {
    let child = Command::new(env!("CARGO_BIN_EXE_prdm-collab"))
        .env_clear()
        .env("DATABASE_URL", database)
        .env("BETTER_AUTH_SECRET", SECRET)
        .env("PRDM_PUBLIC_URL", ORIGIN)
        .env("PRDM_TRUSTED_ORIGINS", ORIGIN)
        .env("PRDM_COLLAB_LISTEN", format!("127.0.0.1:{port}"))
        .kill_on_drop(true)
        .spawn()
        .expect("the binary is built");
    for _ in 0..200 {
        if TcpStream::connect(("127.0.0.1", port)).await.is_ok() {
            return child;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("prdm-collab does not listen");
}

async fn rows(owner: &PgPool) -> String {
    let document = "00000000-0000-4000-8000-00000000000a";
    let state: Vec<u8> =
        sqlx::query_scalar("SELECT working_state FROM documents WHERE id = $1::uuid")
            .bind(document)
            .fetch_one(owner)
            .await
            .unwrap();
    let rows: Vec<(Vec<u8>, Value, Value)> = sqlx::query_as(
        "SELECT \"update\", struct_ranges, delete_ranges FROM doc_updates \
         WHERE document_id = $1::uuid ORDER BY seq",
    )
    .bind(document)
    .fetch_all(owner)
    .await
    .unwrap();
    let rows: Vec<_> = rows
        .into_iter()
        .map(|(update, structs, deletes)| {
            json!({"update": STANDARD.encode(update), "structRanges": structs, "deleteRanges": deletes})
        })
        .collect();
    json!({"state": STANDARD.encode(state), "rows": rows}).to_string()
}

async fn one<T>(owner: &PgPool, query: &str) -> T
where
    T: Send + Unpin + for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres>,
{
    sqlx::query_scalar(query).fetch_one(owner).await.unwrap()
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres and `npm ci`"]
async fn no_acknowledged_edit_is_lost_and_the_rows_are_those_of_node() {
    let (_, url) = postgres::database_with_url(SEED).await;
    let owner_url = std::env::var("PRDM_TEST_OWNER_URL").unwrap();
    let (server, _) = owner_url.rsplit_once('/').unwrap();
    let database = url.rsplit_once('/').unwrap().1;
    let owner = PgPool::connect(&format!("{server}/{database}"))
        .await
        .unwrap();

    let port = TcpListener::bind("127.0.0.1:0")
        .await
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let mut collab = start(&url, port).await;
    // The gateway in front, as deployed: it only tunnels `/collab`.
    let config = Config::from_vars(|name| {
        (name == "PRDM_GATEWAY_COLLAB_UPSTREAM").then(|| format!("http://127.0.0.1:{port}"))
    })
    .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let gateway = listener.local_addr().unwrap();
    tokio::spawn(prdm_server::serve(
        listener,
        prdm_server::app(&config),
        prdm_server::HEADER_READ_TIMEOUT,
    ));

    let request = json!({
        "url": format!("ws://{gateway}/collab"),
        "origin": ORIGIN,
        "cookies": {"editor": cookie("editor"), "second": cookie("second"), "viewer": cookie("viewer")},
        "project": "00000000-0000-4000-8000-000000000001",
    });
    let mut peer = Command::new("node")
        .arg("crates/server/tests/support/collab_process_peer.mjs")
        .arg(request.to_string())
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .expect("node is on the PATH");
    let mut input = peer.stdin.take().expect("piped");
    let mut lines = BufReader::new(peer.stdout.take().expect("piped")).lines();
    let last_seq = "SELECT max(seq) FROM doc_updates WHERE document_id::text LIKE '%a'";
    let snapshot_seq = "SELECT snapshot_seq FROM documents WHERE id::text LIKE '%a'";
    let script = async {
        while let Some(line) = lines.next_line().await.unwrap() {
            let answer = match line.as_str() {
                "kill" => {
                    collab.kill().await.unwrap();
                    collab = start(&url, port).await;
                    "done".to_owned()
                }
                "term" => {
                    let pid = collab.id().expect("running").to_string();
                    let sent = Command::new("kill").arg(&pid).status().await.unwrap();
                    assert!(sent.success());
                    assert!(collab.wait().await.unwrap().success(), "a clean exit");
                    let stored: i32 = one(&owner, snapshot_seq).await;
                    assert_eq!(stored, one::<i32>(&owner, last_seq).await, "flushed");
                    collab = start(&url, port).await;
                    "done".to_owned()
                }
                "archive" => {
                    sqlx::raw_sql(
                        "UPDATE documents SET workflow_state = 'archived' WHERE id::text LIKE '%a'",
                    )
                    .execute(&owner)
                    .await
                    .unwrap();
                    "done".to_owned()
                }
                "rows" => rows(&owner).await,
                _ => {
                    println!("{line}");
                    continue;
                }
            };
            input
                .write_all(format!("{answer}\n").as_bytes())
                .await
                .unwrap();
        }
        peer.wait().await.unwrap()
    };
    let status = tokio::time::timeout(Duration::from_secs(120), script)
        .await
        .expect("the peer ends");
    assert!(status.success(), "the Node peer failed, see above");

    stored_as_node_stores(&owner).await;
}

async fn stored_as_node_stores(owner: &PgPool) {
    let count = |query: &'static str| one::<i64>(owner, query);
    // The server's own rows: one seed per document and the patch, with no user.
    assert_eq!(
        count("SELECT count(*) FROM doc_updates WHERE actor_kind = 'system' AND user_id IS NULL")
            .await,
        3
    );
    assert_eq!(
        count(
            "SELECT count(*) FROM doc_updates WHERE actor_kind = 'user' AND connection_id IS NULL"
        )
        .await,
        0
    );
    assert_eq!(
        count("SELECT count(*) FROM doc_client_bindings WHERE user_id IN ('editor', 'second')")
            .await,
        count("SELECT count(*) FROM doc_client_bindings").await
    );
    assert_eq!(
        count("SELECT count(*) FROM documents WHERE pending_editable_patch IS NOT NULL").await,
        0
    );
    assert_eq!(
        count("SELECT count(*) FROM documents WHERE last_validation IS NOT NULL").await,
        2
    );
    assert_eq!(
        count(
            "SELECT count(*) FROM audit_log WHERE action = 'collab.update_rejected_spoofing' \
               AND actor_id = 'second'"
        )
        .await,
        1
    );
}
