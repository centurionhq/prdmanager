//! WO-1346: the websocket of `/collab` against the app's own `@hocuspocus/provider`. Needs a throwaway
//! Postgres (see `tests/auth.rs`), `node` and the repository's `node_modules` (`npm ci`).
//!
//! The actor here is a stand-in with no CRDT: it keeps the updates it is given and replays them all.
//! The real one is not written; see `docs/model/collab-go-no-go.md`.

mod support;

#[path = "support/postgres.rs"]
mod postgres;

use std::{collections::HashMap, process::Stdio, sync::Arc, sync::Mutex, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use bytes::Bytes;
use hmac::{Hmac, Mac};
use prdm_server::{
    auth::{session_cookie_name, SessionAuth},
    collab::{
        actor::{ConnectionId, RoomMessage, Rooms},
        limits::Limits,
        outbox::Outbox,
        permissions::{Grant, PgPermissions},
        socket::{router, Collab},
    },
};
use serde_json::json;
use sha2::Sha256;
use sqlx::PgPool;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
};
use uuid::Uuid;

const SECRET: &str = "test-secret-test-secret-test-secret-0001";
const ORIGIN: &str = "https://app.example.test";

/// `editor`, `second` (editors), `viewer` and `outsider` (another organization), and in the project a
/// document to write and a generated one.
const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt")
  SELECT u, initcap(u), u || '@example.test', now(), now()
  FROM unnest(ARRAY['editor', 'second', 'viewer', 'outsider']) u;
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  SELECT id, 'token-' || id, id, now() + interval '1 day', now(), now() FROM "user";
INSERT INTO organization (id, name, slug, "createdAt")
  VALUES ('o1', 'One', 'one', now()), ('o2', 'Two', 'two', now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES
  ('m1', 'o1', 'editor', 'member', now()), ('m2', 'o1', 'second', 'member', now()),
  ('m3', 'o1', 'viewer', 'member', now()), ('m4', 'o2', 'outsider', 'owner', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id)
  VALUES ('00000000-0000-4000-8000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001');
INSERT INTO project_members (project_id, user_id, org_id, role)
  SELECT '00000000-0000-4000-8000-000000000001', u, 'o1', r::project_role
  FROM (VALUES ('editor', 'editor'), ('second', 'editor'), ('viewer', 'viewer')) v(u, r);
INSERT INTO documents (id, org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state)
  SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid, 'o1',
         '00000000-0000-4000-8000-000000000001', 'PRD-00' || n, 'PRD', 'T',
         'docs/prd/PRD-00' || n || '.md', o::document_origin, 'draft'
  FROM (VALUES ('a', 'collab'), ('b', 'generated'), ('c', 'collab')) v(n, o);
"#;

#[derive(Default)]
struct Room {
    updates: Vec<Bytes>,
    peers: HashMap<ConnectionId, Outbox>,
}

#[derive(Default, Clone)]
struct Replay(Arc<Mutex<HashMap<Uuid, mpsc::Sender<RoomMessage>>>>);

async fn room(mut mailbox: mpsc::Receiver<RoomMessage>) {
    let mut room = Room::default();
    while let Some(message) = mailbox.recv().await {
        match message {
            RoomMessage::Join {
                connection, outbox, ..
            } => {
                room.peers.insert(connection, outbox);
            }
            RoomMessage::SyncStep1 { connection, .. } => {
                let Some(peer) = room.peers.get(&connection) else {
                    continue;
                };
                for update in &room.updates {
                    peer.update(update);
                }
                // An empty update and an empty state vector.
                peer.sync_step2(&[0, 0]);
                peer.sync_step1(&[0]);
            }
            RoomMessage::Update { connection, update } => {
                if let Some(peer) = room.peers.get(&connection) {
                    peer.sync_status(true);
                }
                // What a client with nothing to say sends.
                if update[..] == [0, 0] {
                    continue;
                }
                for (id, peer) in &room.peers {
                    if *id != connection {
                        peer.update(&update);
                    }
                }
                room.updates.push(update);
            }
            RoomMessage::Offered { connection, update } => {
                if let Some(peer) = room.peers.get(&connection) {
                    peer.sync_status(update[..] == [0, 0]);
                }
            }
            RoomMessage::Awareness { update, .. } => {
                for peer in room.peers.values() {
                    peer.awareness(&update);
                }
            }
            RoomMessage::QueryAwareness { .. } => {}
            RoomMessage::Leave { connection } => {
                room.peers.remove(&connection);
            }
        }
    }
}

impl Rooms for Replay {
    fn open(
        &self,
        grant: &Grant,
    ) -> impl std::future::Future<Output = Option<mpsc::Sender<RoomMessage>>> + Send {
        let mut rooms = self.0.lock().unwrap();
        let sender = rooms.entry(grant.name.document).or_insert_with(|| {
            let (sender, mailbox) = mpsc::channel(64);
            tokio::spawn(room(mailbox));
            sender
        });
        std::future::ready(Some(sender.clone()))
    }
}

fn cookie(user: &str) -> String {
    let token = format!("token-{user}");
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(token.as_bytes());
    let signature = STANDARD.encode(mac.finalize().into_bytes());
    let name = session_cookie_name(None, ORIGIN);
    format!("{name}={token}.{signature}")
}

async fn serve(pool: &PgPool, limits: Limits) -> String {
    let name = session_cookie_name(None, ORIGIN);
    let app = router(Collab {
        auth: SessionAuth::new(pool.clone(), SECRET, name),
        trusted_origins: vec![ORIGIN.to_owned()],
        permissions: PgPermissions::new(pool.clone()),
        rooms: Replay::default(),
        limits,
    });
    format!("ws://{}/collab", support::serve(app).await)
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres and `npm ci`"]
async fn the_real_provider_is_let_in_and_kept_to_its_permissions() {
    let (pool, url) = postgres::database_with_url(SEED).await;
    let owner_url = std::env::var("PRDM_TEST_OWNER_URL").unwrap();
    let (server, _) = owner_url.rsplit_once('/').unwrap();
    let database = url.rsplit_once('/').unwrap().1;
    let owner = PgPool::connect(&format!("{server}/{database}"))
        .await
        .unwrap();
    let limits = Limits {
        revalidate: Duration::from_millis(300),
        ..Limits::default()
    };
    let small = Limits {
        connections_per_user: 1,
        queued_messages: 5,
        updates_per_second_per_user: 3,
        idle: Duration::from_secs(2),
        ..Limits::default()
    };
    let request = json!({
        "url": serve(&pool, limits).await,
        "small": serve(&pool, small).await,
        "origin": ORIGIN,
        "cookies": {
            "editor": cookie("editor"), "second": cookie("second"),
            "viewer": cookie("viewer"), "outsider": cookie("outsider"),
        },
        "project": "00000000-0000-4000-8000-000000000001",
    });

    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let mut child = tokio::process::Command::new("node")
        .arg("crates/server/tests/support/collab_ws_peer.mjs")
        .arg(request.to_string())
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .expect("node is on the PATH");
    let mut input = child.stdin.take().expect("piped");
    let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
    let script = async {
        while let Some(line) = lines.next_line().await.unwrap() {
            // The peer asks for a change only the database can make, and waits for the answer.
            let change = match line.as_str() {
                "demote" => "UPDATE project_members SET role = 'viewer' WHERE user_id = 'editor'",
                "remove" => "DELETE FROM project_members WHERE user_id = 'second'",
                "sign-out" => "DELETE FROM session WHERE \"userId\" = 'editor'",
                _ => {
                    println!("{line}");
                    continue;
                }
            };
            sqlx::raw_sql(change).execute(&owner).await.unwrap();
            input.write_all(b"done\n").await.unwrap();
        }
        child.wait().await.unwrap()
    };
    let status = tokio::time::timeout(Duration::from_secs(120), script)
        .await
        .expect("the peer ends");
    assert!(status.success(), "the Node peer failed, see above");
}
