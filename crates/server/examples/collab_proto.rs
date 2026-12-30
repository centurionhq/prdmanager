//! SDD-179, go/no-go (WO-1324): a prototype of `/collab` in Rust, driven by
//! `tests/support/collab_battery.mjs` against the app's own `@hocuspocus/provider`. It is not part of the
//! gateway.
//!
//! It speaks the Hocuspocus 4.7.0 frames (a document name, a message type, its payload) and keeps the
//! decisions of `packages/server/src/collab` that a client can observe. Stand-ins: the role comes from a
//! `role=` cookie, updates are kept in one file per document, and every name is `Test User`. Not done:
//! the size, rate and connection limits, revalidation, versions, blame and live validation.
//!
//! Updates, state vectors and awareness go through `collab_guard` before anything decodes them. A panic of
//! `yrs` discards that document, which is loaded again from its file. That does not cover memory corruption:
//! the known cases are fixed in `crates/yrs-patched`, see docs/model/collab-go-no-go.md.
//!
//! `collab_proto <port> <state dir> <trusted origin>` prints the port it listens on.

#[path = "../tests/support/collab_guard.rs"]
#[allow(dead_code)]
mod collab_guard;
#[path = "../tests/support/collab_yrs.rs"]
#[allow(dead_code)]
mod collab_yrs;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write as _;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as Route, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};
use yrs::encoding::read::{Cursor, Read};
use yrs::encoding::write::Write;
use yrs::updates::encoder::Encode;
use yrs::{ClientID, Doc, ReadTxn, Transact, Update};

const SYNC: u8 = 0;
const AWARENESS: u8 = 1;
const AUTH: u8 = 2;
const STATELESS: u8 = 5;
const CLOSE: u8 = 7;
const SYNC_STATUS: u8 = 8;

const SERVER_CLOSED: &str = "Server closed the connection";
const RESET: &str = "Reset Connection";

struct Peer {
    tx: UnboundedSender<Vec<u8>>,
    user: String,
    read_only: bool,
    /// Awareness clients that leave with this connection.
    clients: HashSet<u32>,
}

struct Room {
    doc: Doc,
    log: PathBuf,
    peers: HashMap<u64, Peer>,
    awareness: BTreeMap<u32, (u32, String)>,
    bindings: HashMap<u64, String>,
    archived: bool,
}

struct Server {
    rooms: Mutex<HashMap<String, Room>>,
    state: PathBuf,
    origin: String,
    next: AtomicU64,
}

fn frame(name: &str, kind: u8, body: impl FnOnce(&mut Vec<u8>)) -> Vec<u8> {
    let mut out = Vec::new();
    out.write_string(name);
    out.write_var(kind);
    body(&mut out);
    out
}

/// A string borrowed from the message, not from the cursor.
fn text<'a>(cursor: &mut Cursor<'a>) -> Option<&'a str> {
    let len: u32 = cursor.read_var().ok()?;
    let end = cursor.next.checked_add(len as usize)?;
    let bytes = cursor.buf.get(cursor.next..end)?;
    cursor.next = end;
    std::str::from_utf8(bytes).ok()
}

fn awareness_frame(name: &str, entries: &[(u32, u32, &str)]) -> Vec<u8> {
    let mut update = Vec::new();
    update.write_var(entries.len());
    for &(client, clock, state) in entries {
        update.write_var(client);
        update.write_var(clock);
        update.write_string(state);
    }
    frame(name, AWARENESS, |out| out.write_buf(&update))
}

impl Room {
    fn load(state: &Path, name: &str) -> Self {
        let mut room = Room {
            doc: collab_yrs::document(1).0,
            log: state.join(format!("{name}.log")),
            peers: HashMap::new(),
            awareness: BTreeMap::new(),
            bindings: HashMap::new(),
            archived: state.join(format!("{name}.archived")).exists(),
        };
        let stored = std::fs::read(&room.log).unwrap_or_default();
        let mut cursor = Cursor::new(&stored);
        while cursor.has_content() {
            let Some(user) = text(&mut cursor).map(str::to_owned) else {
                break;
            };
            let Some(update) = cursor
                .read_buf()
                .ok()
                .and_then(|b| collab_yrs::decode(b).ok())
            else {
                break;
            };
            room.bind(&update, &user);
            room.doc
                .transact_mut()
                .apply_update(update)
                .expect("a stored update");
        }
        room
    }

    fn bind(&mut self, update: &Update, user: &str) {
        for (client, _, _) in collab_yrs::update_ranges(update).0 {
            self.bindings
                .entry(client)
                .or_insert_with(|| user.to_owned());
        }
    }

    /// `checkUpdateAgainstBindings` of `@prdm/collab`.
    fn accepts(&self, update: &Update, user: &str) -> bool {
        let known = self.doc.transact().state_vector();
        let (structs, deletes) = collab_yrs::update_ranges(update);
        structs.iter().all(|&(client, from, to)| {
            let have = known.get(&ClientID::new(client));
            from <= have && (to <= have || self.bindings.get(&client).is_none_or(|u| u == user))
        }) && deletes
            .iter()
            .all(|&(client, clock, len)| clock + len <= known.get(&ClientID::new(client)))
    }

    fn broadcast(&self, message: &[u8]) {
        for peer in self.peers.values() {
            let _ = peer.tx.send(message.to_vec());
        }
    }

    /// Written before it is sent to anyone, and only once it applied: a stored update that panics would
    /// make the document impossible to load.
    fn apply(&mut self, name: &str, update: Update, bytes: &[u8], user: &str) {
        self.bind(&update, user);
        let diff = {
            let mut txn = self.doc.transact_mut();
            if txn.apply_update(update).is_err() {
                return;
            }
            txn.encode_update_v1()
        };
        let mut record = Vec::new();
        record.write_string(user);
        record.write_buf(bytes);
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.log)
            .and_then(|mut log| log.write_all(&record))
            .expect("the update is stored");
        // Two zero counts: the update added nothing.
        if diff != [0, 0] {
            self.broadcast(&frame(name, SYNC, |out| {
                out.write_var(2_u8);
                out.write_buf(&diff);
            }));
            self.broadcast(&frame(name, STATELESS, |out| {
                out.write_string(r#"{"type":"blame:stale"}"#);
            }));
        }
    }

    /// Closes one document of a socket, not the socket.
    fn close(&mut self, name: &str, id: u64, reason: &str) {
        let Some(peer) = self.peers.remove(&id) else {
            return;
        };
        let gone: Vec<_> = peer
            .clients
            .iter()
            .filter_map(|client| {
                self.awareness
                    .remove(client)
                    .map(|(clock, _)| (*client, clock + 1, "null"))
            })
            .collect();
        if !gone.is_empty() {
            self.broadcast(&awareness_frame(name, &gone));
        }
        let _ = peer
            .tx
            .send(frame(name, CLOSE, |out| out.write_string(reason)));
    }

    /// `awareness.ts`: one entry per message, only `cursor` and `selection` from the client, name and
    /// color from the server.
    fn presence(&mut self, name: &str, id: u64, update: &[u8]) {
        if collab_guard::awareness(update).is_err() {
            return;
        }
        let mut cursor = Cursor::new(update);
        if !matches!(cursor.read_var::<u32>(), Ok(1)) {
            return;
        }
        let (Ok(client), Ok(clock)) = (cursor.read_var::<u32>(), cursor.read_var::<u32>()) else {
            return;
        };
        let Some(Ok(sent)) = text(&mut cursor).map(serde_json::from_str::<Value>) else {
            return;
        };
        let Some(peer) = self.peers.get_mut(&id) else {
            return;
        };
        if self
            .awareness
            .get(&client)
            .is_some_and(|(known, _)| *known > clock)
        {
            return;
        }
        let state = if sent.is_null() {
            peer.clients.remove(&client);
            self.awareness.remove(&client);
            "null".to_owned()
        } else {
            let mut kept = serde_json::Map::new();
            for key in ["cursor", "selection"] {
                if let Some(value) = sent.get(key) {
                    kept.insert(key.to_owned(), value.clone());
                }
            }
            if Value::Object(kept.clone()).to_string().len() > 2048 {
                return;
            }
            let color = format!("hsl({}, 70%, 50%)", hue(&peer.user));
            kept.insert("name".into(), json!("Test User"));
            kept.insert("color".into(), json!(color));
            kept.insert(
                "user".into(),
                json!({ "name": "Test User", "color": color }),
            );
            let state = Value::Object(kept).to_string();
            peer.clients.insert(client);
            self.awareness.insert(client, (clock, state.clone()));
            state
        };
        self.broadcast(&awareness_frame(name, &[(client, clock, &state)]));
    }

    /// One message of an authenticated connection. `false` when the document was closed for it.
    fn handle(&mut self, name: &str, id: u64, kind: u8, cursor: &mut Cursor<'_>) -> bool {
        let Some(peer) = self.peers.get(&id) else {
            return false;
        };
        let (tx, user, read_only) = (peer.tx.clone(), peer.user.clone(), peer.read_only);
        let ack = |saved: bool| {
            let _ = tx.send(frame(name, SYNC_STATUS, |out| {
                out.write_var(u8::from(saved));
            }));
        };
        match kind {
            SYNC => {
                let (Ok(step), Ok(payload)) = (cursor.read_var::<u8>(), cursor.read_buf()) else {
                    return true;
                };
                if step == 0 {
                    let Ok(theirs) = collab_guard::state_vector(payload) else {
                        return true;
                    };
                    let txn = self.doc.transact();
                    let diff = txn.encode_state_as_update_v1(&theirs);
                    let mine = txn.state_vector().encode_v1();
                    for (step, bytes) in [(0_u8, mine), (1, diff)] {
                        let _ = tx.send(frame(name, SYNC, |out| {
                            out.write_var(step);
                            out.write_buf(&bytes);
                        }));
                    }
                    return true;
                }
                let Ok(update) = collab_yrs::decode(payload) else {
                    self.close(name, id, RESET);
                    return false;
                };
                if read_only {
                    ack(step == 1 && collab_yrs::contains(&self.doc.transact(), &update));
                } else if !self.accepts(&update, &user) {
                    self.close(name, id, RESET);
                    return false;
                } else {
                    self.apply(name, update, payload, &user);
                    ack(true);
                }
                true
            }
            AWARENESS => {
                if let Ok(update) = cursor.read_buf() {
                    self.presence(name, id, update);
                }
                true
            }
            STATELESS => {
                self.close(name, id, SERVER_CLOSED);
                false
            }
            CLOSE => {
                self.close(name, id, "provider_initiated");
                false
            }
            _ => true,
        }
    }
}

fn hue(user: &str) -> i32 {
    user.encode_utf16()
        .fold(0_i32, |hash, unit| {
            hash.wrapping_mul(31).wrapping_add(unit.into())
        })
        .wrapping_abs()
        % 360
}

/// A document of one socket: queued until its authentication arrives, as `ClientConnection` does.
enum Slot {
    Pending(Vec<Vec<u8>>),
    Open,
}

impl Server {
    fn rooms(&self) -> MutexGuard<'_, HashMap<String, Room>> {
        self.rooms.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn receive(
        &self,
        data: &[u8],
        id: u64,
        role: &str,
        tx: &UnboundedSender<Vec<u8>>,
        slots: &mut HashMap<String, Slot>,
    ) {
        let mut cursor = Cursor::new(data);
        let (Some(name), Ok(kind)) = (text(&mut cursor), cursor.read_var::<u8>()) else {
            return;
        };
        // The name becomes a file name.
        if !name
            .bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b'-' || b == b':')
        {
            return;
        }
        let mut rooms = self.rooms();
        let room = rooms
            .entry(name.to_owned())
            .or_insert_with(|| Room::load(&self.state, name));
        let slot = slots
            .entry(name.to_owned())
            .or_insert_with(|| Slot::Pending(Vec::new()));
        match slot {
            Slot::Open => {
                // Gone from the room: closed by the server. The message starts a new queue.
                if !room.peers.contains_key(&id) {
                    *slot = Slot::Pending(Vec::new());
                    drop(rooms);
                    return self.receive(data, id, role, tx, slots);
                }
                match catch_unwind(AssertUnwindSafe(|| {
                    room.handle(name, id, kind, &mut cursor)
                })) {
                    Ok(true) => {}
                    Ok(false) => {
                        slots.remove(name);
                    }
                    Err(_) => {
                        if let Some(mut broken) = rooms.remove(name) {
                            for peer in broken.peers.keys().copied().collect::<Vec<_>>() {
                                broken.close(name, peer, RESET);
                            }
                        }
                        slots.remove(name);
                    }
                }
            }
            Slot::Pending(queue) if kind != AUTH => {
                if queue.len() < 1000 {
                    queue.push(data.to_vec());
                }
            }
            Slot::Pending(queue) => {
                if role == "stranger" {
                    let _ = tx.send(frame(name, AUTH, |out| {
                        out.write_var(1_u8);
                        out.write_string("permission-denied");
                    }));
                    slots.remove(name);
                    return;
                }
                let queued = std::mem::take(queue);
                *slot = Slot::Open;
                let read_only = role == "viewer" || room.archived;
                let _ = tx.send(frame(name, AUTH, |out| {
                    out.write_var(2_u8);
                    out.write_string(if read_only { "readonly" } else { "read-write" });
                }));
                let peer = Peer {
                    tx: tx.clone(),
                    user: role.to_owned(),
                    read_only,
                    clients: HashSet::new(),
                };
                room.peers.insert(id, peer);
                if !room.awareness.is_empty() {
                    let states: Vec<_> = room
                        .awareness
                        .iter()
                        .map(|(client, (clock, state))| (*client, *clock, state.as_str()))
                        .collect();
                    let _ = tx.send(awareness_frame(name, &states));
                }
                drop(rooms);
                for message in queued {
                    self.receive(&message, id, role, tx, slots);
                }
            }
        }
    }
}

async fn socket(server: Arc<Server>, role: String, socket: WebSocket) {
    let id = server.next.fetch_add(1, Ordering::Relaxed);
    let (mut sink, mut stream) = socket.split();
    let (tx, mut outgoing) = unbounded_channel::<Vec<u8>>();
    let writer = tokio::spawn(async move {
        while let Some(message) = outgoing.recv().await {
            if sink.send(Message::Binary(message.into())).await.is_err() {
                break;
            }
        }
    });
    let mut slots = HashMap::new();
    while let Some(Ok(message)) = stream.next().await {
        if let Message::Binary(data) = message {
            server.receive(&data, id, &role, &tx, &mut slots);
        }
    }
    for (name, room) in server.rooms().iter_mut() {
        room.close(name, id, SERVER_CLOSED);
    }
    writer.abort();
}

async fn upgrade(
    State(server): State<Arc<Server>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let value = |name| {
        headers
            .get(name)
            .and_then(|v: &axum::http::HeaderValue| v.to_str().ok())
    };
    if value(header::ORIGIN) != Some(server.origin.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(role) = value(header::COOKIE).and_then(|c| c.strip_prefix("role=")) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let role = role.to_owned();
    ws.max_message_size(1_048_576)
        .on_upgrade(move |ws| socket(server, role, ws))
}

async fn archive(State(server): State<Arc<Server>>, Route(name): Route<String>) -> StatusCode {
    if std::fs::write(server.state.join(format!("{name}.archived")), "").is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR;
    }
    let mut rooms = server.rooms();
    let room = rooms
        .entry(name.clone())
        .or_insert_with(|| Room::load(&server.state, &name));
    room.archived = true;
    for id in room.peers.keys().copied().collect::<Vec<_>>() {
        room.close(&name, id, SERVER_CLOSED);
    }
    StatusCode::OK
}

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [port, state, origin] = args.as_slice() else {
        return Err(std::io::Error::other(
            "collab_proto <port> <state dir> <origin>",
        ));
    };
    let server = Arc::new(Server {
        rooms: Mutex::default(),
        state: state.into(),
        origin: origin.clone(),
        next: AtomicU64::new(0),
    });
    let app = Router::new()
        .route("/collab", get(upgrade))
        .route("/archive/{name}", post(archive))
        .with_state(server);
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port.parse().unwrap_or(0))).await?;
    println!("{}", listener.local_addr()?.port());
    axum::serve(listener, app).await
}
