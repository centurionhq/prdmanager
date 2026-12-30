//! The live copy of a document (`persistence.ts`, `doc-update-writer.ts`, `anti-spoofing.ts`,
//! `attribution.ts`): one task per open document over `yrs`.
//!
//! An update is checked, applied to this copy, stored, and only then sent to anyone or acknowledged.
//! Applying first keeps out of the log an update `yrs` cannot apply, which would stop the document from
//! loading again. A task that fails in any way forgets its copy and drops its sockets: the clients
//! connect again, the document is loaded from what was stored, and they send what was not acknowledged.

use std::{
    collections::{BTreeMap, HashMap},
    panic::AssertUnwindSafe,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard, PoisonError,
    },
    time::Duration,
};

use bytes::Bytes;
use futures_util::FutureExt;
use serde_json::{json, Map, Value};
use sqlx::PgPool;
use tokio::{
    sync::{mpsc, oneshot},
    time::Instant,
};
use uuid::Uuid;
use yrs::{
    updates::{decoder::Decode, encoder::Encode},
    ClientID, Doc, GetString, Map as _, MapRef, Out, ReadTxn, StateVector, Text, TextRef, Transact,
    Update,
};

use super::{
    actor::{Author, ConnectionId, Disconnect, RoomMessage, Rooms, ServerWrite, Written},
    draft_edit, guard,
    operations::{self, frontmatter_value, json_value, Failure, Operation, Roots, AGENT_ACTOR_ID},
    outbox::Outbox,
    permissions::{Access, DocumentName, Grant},
    protocol,
    store::{Agent, NewUpdate, PgStore},
    validation::Scans,
    ydoc,
};
use crate::{rules::frontmatter_document::parse_document, store::StoreError};

/// Messages waiting for a document before its sockets wait too.
const MAILBOX: usize = 256;
/// Updates stored in one transaction.
const BATCH: usize = 64;
/// Presence entries one connection may hold.
const PRESENCES: usize = 8;
/// The `debounce` and `maxDebounce` of Hocuspocus: when a changed document is snapshot.
const DEBOUNCE: Duration = Duration::from_secs(2);
const MAX_DEBOUNCE: Duration = Duration::from_secs(10);
const RESET: &str = "Reset Connection";
const CLOSED: &str = "Server closed the connection";

/// The sizes past which a document takes no more writes (`limits.ts`).
#[derive(Debug, Clone)]
pub struct DocumentLimits {
    pub rendered_bytes: usize,
    pub state_bytes: usize,
}

impl Default for DocumentLimits {
    fn default() -> Self {
        Self {
            rendered_bytes: 512 * 1024,
            state_bytes: 20 * 1024 * 1024,
        }
    }
}

struct Shared {
    store: PgStore,
    limits: DocumentLimits,
    open: Mutex<HashMap<Uuid, mpsc::Sender<RoomMessage>>>,
    scans: Scans,
    closing: AtomicBool,
}

impl Shared {
    fn open(&self) -> MutexGuard<'_, HashMap<Uuid, mpsc::Sender<RoomMessage>>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The open documents of the process.
#[derive(Clone)]
pub struct DocumentRooms(Arc<Shared>);

impl DocumentRooms {
    /// `pool` must connect as `prdm_app`.
    #[must_use]
    pub fn new(pool: PgPool, limits: DocumentLimits) -> Self {
        Self(Arc::new(Shared {
            store: PgStore::new(pool),
            limits,
            open: Mutex::default(),
            scans: Scans::default(),
            closing: AtomicBool::new(false),
        }))
    }

    /// Stores every open document. Nothing sent afterwards is taken, so nothing of it is
    /// acknowledged: the clients send it again to whoever serves them next.
    pub async fn shutdown(&self) {
        self.0.closing.store(true, Ordering::SeqCst);
        let rooms: Vec<_> = self.0.open().values().cloned().collect();
        let stored = rooms.into_iter().map(|room| async move {
            let (done, stored) = oneshot::channel();
            if room.send(RoomMessage::Shutdown(done)).await.is_ok() {
                let _ = stored.await;
            }
        });
        let all = futures_util::future::join_all(stored);
        if tokio::time::timeout(Duration::from_secs(20), all)
            .await
            .is_err()
        {
            tracing::error!("some documents were not stored in time");
        }
    }
}

/// A request of the server itself that could not be served.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unavailable {
    /// The process is stopping.
    Closing,
    /// The document could not be loaded or written: see the log.
    Failed,
}

/// What the Node server and the gateway do to live documents. They have decided it already, so no
/// permission is looked at here.
impl DocumentRooms {
    async fn ask<T>(
        &self,
        org_id: &str,
        name: DocumentName,
        message: impl FnOnce(oneshot::Sender<T>) -> RoomMessage,
    ) -> Result<T, Unavailable> {
        if self.0.closing.load(Ordering::SeqCst) {
            return Err(Unavailable::Closing);
        }
        let grant = Grant {
            org_id: org_id.to_owned(),
            name,
            access: Access::ReadWrite,
        };
        let room = self.open(&grant).await.ok_or(Unavailable::Failed)?;
        let (reply, answer) = oneshot::channel();
        // The sender goes with this statement: held, it would keep the document loaded.
        room.send(message(reply))
            .await
            .map_err(|_| Unavailable::Failed)?;
        drop(room);
        answer.await.map_err(|_| Unavailable::Failed)
    }

    /// The whole document and the `seq` it is at.
    ///
    /// # Errors
    /// If it cannot be loaded.
    pub async fn read(
        &self,
        org_id: &str,
        name: DocumentName,
    ) -> Result<(Vec<u8>, i32), Unavailable> {
        self.ask(org_id, name, RoomMessage::Read).await
    }

    /// Stored before it reaches anyone.
    ///
    /// # Errors
    /// If it cannot be loaded or stored.
    pub async fn write(
        &self,
        org_id: &str,
        name: DocumentName,
        write: ServerWrite,
    ) -> Result<Written, Unavailable> {
        self.ask(org_id, name, |reply| RoomMessage::Write(write, reply))
            .await
    }

    /// # Errors
    /// If the document cannot be loaded, or the operation cannot be done on it.
    pub async fn operate(
        &self,
        org_id: &str,
        name: DocumentName,
        operation: Operation,
    ) -> Result<Value, Failure> {
        self.ask(org_id, name, |reply| {
            RoomMessage::Operation(operation, reply)
        })
        .await
        .map_err(|_| Failure::Failed)?
    }

    /// # Errors
    /// If the document cannot be loaded or the patch stored: it stays waiting.
    pub async fn apply_patch(&self, org_id: &str, name: DocumentName) -> Result<(), Unavailable> {
        self.ask(org_id, name, RoomMessage::ApplyPatch).await
    }

    fn loaded(&self, document: Option<Uuid>) -> Vec<mpsc::Sender<RoomMessage>> {
        let open = self.0.open();
        match document {
            Some(document) => open.get(&document).cloned().into_iter().collect(),
            None => open.values().cloned().collect(),
        }
    }

    /// To whoever has the document open; nothing when nobody has.
    pub async fn stateless(&self, document: Uuid, payload: String) {
        for room in self.loaded(Some(document)) {
            // A document that just failed has no connections left to tell.
            let _ = room.send(RoomMessage::Stateless(payload.clone())).await;
        }
    }

    pub async fn disconnect(&self, filter: Disconnect) {
        let document = match filter {
            Disconnect::Document(document) => Some(document),
            _ => None,
        };
        for room in self.loaded(document) {
            let _ = room.send(RoomMessage::Disconnect(filter.clone())).await;
        }
    }
}

impl Rooms for DocumentRooms {
    fn open(
        &self,
        grant: &Grant,
    ) -> impl std::future::Future<Output = Option<mpsc::Sender<RoomMessage>>> + Send {
        let sender = if self.0.closing.load(Ordering::SeqCst) {
            // Held and never read: the process is ending, and to refuse the document would tell the
            // client it may not open it.
            let (sender, mailbox) = mpsc::channel(MAILBOX);
            tokio::spawn(async move {
                let _held = mailbox;
                std::future::pending::<()>().await;
            });
            sender
        } else {
            self.0
                .open()
                .entry(grant.name.document)
                .or_insert_with(|| {
                    let (sender, mailbox) = mpsc::channel(MAILBOX);
                    tokio::spawn(run(self.0.clone(), grant.clone(), mailbox));
                    sender
                })
                .clone()
        };
        std::future::ready(Some(sender))
    }
}

/// A failure that costs the copy in memory.
struct Broken(String);

impl From<StoreError> for Broken {
    fn from(error: StoreError) -> Self {
        Self(error.to_string())
    }
}

/// An update the copy now holds, not yet stored.
struct Taken {
    row: Option<NewUpdate>,
    /// What it added, for the other connections.
    diff: Option<Vec<u8>>,
}

enum Refusal {
    /// The connection had left.
    Gone,
    Rejected,
    /// The user and the reason, for the audit log.
    Spoofed(String, String),
    Broken(Broken),
}

struct Peer {
    user_id: String,
    /// `doc_updates.connection_id`.
    connection_id: String,
    outbox: Outbox,
}

struct Room {
    shared: Arc<Shared>,
    grant: Grant,
    doc: Doc,
    fm: MapRef,
    body: TextRef,
    /// The highest `seq` the copy holds.
    seq: i32,
    bindings: HashMap<u64, String>,
    peers: HashMap<ConnectionId, Peer>,
    /// Client id to clock, state and the connection it came from.
    presence: BTreeMap<u64, (u64, String, ConnectionId)>,
    /// The blame at a `seq`: every client asks again after each snapshot.
    blame: Option<(i32, Value)>,
    /// Roughly the size of the encoded state.
    state_bytes: usize,
    /// When the first and the last change not yet in a snapshot were made.
    dirty: Option<(Instant, Instant)>,
}

async fn run(shared: Arc<Shared>, grant: Grant, mut mailbox: mpsc::Receiver<RoomMessage>) {
    let document = grant.name.document;
    let mut room = Room::empty(shared.clone(), grant);
    let outcome = AssertUnwindSafe(room.serve(&mut mailbox))
        .catch_unwind()
        .await
        .unwrap_or_else(|_| Err(Broken("panic".into())));
    let Err(Broken(reason)) = outcome else {
        return;
    };
    tracing::error!(%document, reason, "document dropped");
    // Before anything else opens it again, so that it starts from what is stored.
    shared.open().remove(&document);
    for peer in room.peers.values() {
        peer.outbox.disconnect();
    }
    // Sockets that still hold the mailbox are dropped as they join, never left without an answer.
    while let Some(message) = mailbox.recv().await {
        if let RoomMessage::Join { outbox, .. } = message {
            outbox.disconnect();
        }
    }
}

impl Room {
    fn empty(shared: Arc<Shared>, grant: Grant) -> Self {
        let mut client = [0; 4];
        // Without randomness the id is 0, which is as good as any other.
        let _ = getrandom::fill(&mut client);
        let (doc, fm, body) = ydoc::document(u32::from_le_bytes(client));
        Self {
            shared,
            grant,
            doc,
            fm,
            body,
            seq: 0,
            bindings: HashMap::new(),
            peers: HashMap::new(),
            presence: BTreeMap::new(),
            blame: None,
            state_bytes: 0,
            dirty: None,
        }
    }

    async fn serve(&mut self, mailbox: &mut mpsc::Receiver<RoomMessage>) -> Result<(), Broken> {
        self.load().await?;
        loop {
            let now = Instant::now();
            // With nobody connected it looks often whether it can be unloaded.
            let wake = match self.dirty {
                _ if self.peers.is_empty() => now + Duration::from_millis(100),
                Some((first, last)) => (last + DEBOUNCE).min(first + MAX_DEBOUNCE),
                None => now + Duration::from_secs(3600),
            };
            if let Ok(message) = tokio::time::timeout_at(wake, mailbox.recv()).await {
                let Some(message) = message else {
                    return Ok(());
                };
                self.handle(message, mailbox).await?;
            }
            let due = self.dirty.is_some_and(|(first, last)| {
                Instant::now() >= (last + DEBOUNCE).min(first + MAX_DEBOUNCE)
            });
            if due || (self.peers.is_empty() && mailbox.is_empty()) {
                self.store().await?;
            }
            if self.peers.is_empty() && self.unload(mailbox) {
                return Ok(());
            }
        }
    }

    /// Whether the document left the registry: nobody can send to it anymore.
    fn unload(&self, mailbox: &mpsc::Receiver<RoomMessage>) -> bool {
        if self.dirty.is_some() {
            return false;
        }
        let mut open = self.shared.open();
        let document = self.grant.name.document;
        // Only the registry holds the mailbox: under its lock nobody gets another.
        let unused = mailbox.is_empty() && mailbox.sender_strong_count() == 1;
        if unused {
            open.remove(&document);
            if open.is_empty() {
                self.shared.scans.clear();
            }
        }
        unused
    }

    /// The snapshot, what was written after it, the latest version for a document nobody ever wrote
    /// to, and the patch a write of the engine left waiting.
    async fn load(&mut self) -> Result<(), Broken> {
        let (loading, stored) = self.shared.store.load(&self.grant).await?;
        for bytes in stored.snapshot.iter().chain(&stored.tail) {
            // Not through the guard: it was stored, by this server or by Node.
            let update = Update::decode_v1(bytes).map_err(|error| Broken(error.to_string()))?;
            self.doc
                .transact_mut()
                .apply_update(update)
                .map_err(|error| Broken(error.to_string()))?;
        }
        self.bindings = stored.bindings;
        let mut own = Vec::new();
        if let Some((markdown, path)) = &stored.seed {
            own.extend(self.seed(markdown, path));
        }
        if let Some(patch) = &stored.pending_patch {
            own.extend(self.patch(patch));
        }
        let clear = stored.pending_patch.is_some();
        self.seq = self
            .shared
            .store
            .loaded(loading, &self.grant, stored.seq, &own, clear)
            .await?;
        if !own.is_empty() {
            self.changed();
        }
        self.state_bytes = self.state().len();
        Ok(())
    }

    /// The row of what a transaction of the server itself did.
    fn server_update(
        &self,
        change: impl FnOnce(&mut yrs::TransactionMut<'_>),
    ) -> Option<NewUpdate> {
        let update = {
            let mut txn = self.doc.transact_mut();
            change(&mut txn);
            txn.encode_update_v1()
        };
        let (structs, deletes) = ydoc::update_ranges(&Update::decode_v1(&update).ok()?);
        (!structs.is_empty() || !deletes.is_empty()).then_some(NewUpdate {
            user_id: None,
            agent: None,
            connection_id: None,
            update,
            structs,
            deletes,
        })
    }

    /// `seedFromMarkdown`. A version that does not parse leaves the document empty.
    fn seed(&self, markdown: &str, path: &str) -> Option<NewUpdate> {
        let Some(Ok(parsed)) = parse_document(markdown, path) else {
            return None;
        };
        self.server_update(|txn| {
            for (key, value) in &parsed.frontmatter {
                if let Some(value) = frontmatter_value(value) {
                    self.fm.insert(txn, key.as_str(), value);
                }
            }
            self.body.insert(txn, 0, &parsed.node.body);
        })
    }

    /// `applyPendingPatch`: a field with a value the document cannot hold is left out.
    fn patch(&self, patch: &Map<String, Value>) -> Option<NewUpdate> {
        self.server_update(|txn| {
            for (key, value) in patch {
                if let Some(value) = frontmatter_value(value) {
                    self.fm.insert(txn, key.as_str(), value);
                }
            }
        })
    }

    fn state(&self) -> Vec<u8> {
        self.doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default())
    }

    fn changed(&mut self) {
        let now = Instant::now();
        let first = self.dirty.map_or(now, |(first, _)| first);
        self.dirty = Some((first, now));
    }

    fn broadcast(&self, send: impl Fn(&Outbox) -> bool) {
        for peer in self.peers.values() {
            send(&peer.outbox);
        }
    }

    /// The snapshot, and what hangs from it: blame is stale and the document is validated again.
    async fn store(&mut self) -> Result<(), Broken> {
        if self.dirty.is_none() {
            return Ok(());
        }
        let state = self.state();
        self.shared
            .store
            .save_snapshot(&self.grant, &state, self.seq)
            .await?;
        self.state_bytes = state.len();
        self.dirty = None;
        self.broadcast(|peer| peer.stateless(r#"{"type":"blame:stale"}"#));
        // Advice to the editor: failing to give it costs nothing that is stored.
        if let Err(error) = self.validate().await {
            tracing::warn!(document = %self.grant.name.document, %error, "live validation");
        }
        Ok(())
    }

    async fn validate(&self) -> Result<(), StoreError> {
        let (fields, body) = {
            let txn = self.doc.transact();
            let fields: Map<String, Value> = self
                .fm
                .iter(&txn)
                .filter_map(|(key, value)| match value {
                    Out::Any(value) => Some((key.to_owned(), json_value(&value)?)),
                    _ => None,
                })
                .collect();
            (fields, self.body.get_string(&txn))
        };
        let pool = self.shared.store.pool();
        let issues = self
            .shared
            .scans
            .issues(pool, &self.grant, fields, body)
            .await?;
        self.shared
            .store
            .save_validation(&self.grant, &issues)
            .await?;
        let message = json!({"type": "validation:updated", "issues": issues});
        self.broadcast(|peer| peer.stateless(&message.to_string()));
        Ok(())
    }

    async fn audit(&self, user_id: &str, action: &str, key: &str, value: String) {
        let metadata = Map::from_iter([(key.to_owned(), Value::from(value))]);
        let written = self
            .shared
            .store
            .audit(&self.grant, user_id, action, metadata)
            .await;
        if let Err(error) = written {
            tracing::error!(%error, action, "audit");
        }
    }

    async fn handle(
        &mut self,
        message: RoomMessage,
        mailbox: &mut mpsc::Receiver<RoomMessage>,
    ) -> Result<(), Broken> {
        match message {
            RoomMessage::Update { connection, update } => {
                let mut batch = vec![(connection, update)];
                // What piled up while the last batch was stored goes in one transaction.
                let mut next = None;
                while batch.len() < BATCH {
                    match mailbox.try_recv() {
                        Ok(RoomMessage::Update { connection, update }) => {
                            batch.push((connection, update));
                        }
                        Ok(other) => {
                            next = Some(other);
                            break;
                        }
                        Err(_) => break,
                    }
                }
                self.write(batch).await?;
                if let Some(next) = next {
                    Box::pin(self.handle(next, mailbox)).await?;
                }
            }
            RoomMessage::Join {
                connection,
                user_id,
                outbox,
            } => {
                if !self.presence.is_empty() {
                    outbox.awareness(&self.presences());
                }
                let peer = Peer {
                    user_id,
                    connection_id: Uuid::new_v4().to_string(),
                    outbox,
                };
                self.peers.insert(connection, peer);
            }
            RoomMessage::SyncStep1 {
                connection,
                state_vector,
            } => self.sync(connection, &state_vector),
            RoomMessage::Offered { connection, update } => {
                if let Some(peer) = self.peers.get(&connection) {
                    let known = guard::update(&update)
                        .is_ok_and(|update| ydoc::contains(&self.doc.transact(), &update));
                    peer.outbox.sync_status(known);
                }
            }
            RoomMessage::Awareness { connection, update } => self.awareness(connection, &update),
            RoomMessage::QueryAwareness { connection } => {
                if let Some(peer) = self.peers.get(&connection) {
                    peer.outbox.awareness(&self.presences());
                }
            }
            RoomMessage::Leave { connection } => self.leave(connection),
            RoomMessage::Refused {
                user_id,
                action,
                reason,
            } => {
                let (key, value) = if action == "collab.stateless_rejected" {
                    let name = self.grant.name;
                    (
                        "documentName",
                        format!("{}:{}", name.project, name.document),
                    )
                } else {
                    ("reason", reason)
                };
                self.audit(&user_id, action, key, value).await;
            }
            RoomMessage::Read(reply) => {
                let _ = reply.send((self.state(), self.seq));
            }
            RoomMessage::Write(write, reply) => {
                let written = self.server_write(write).await?;
                let _ = reply.send(written);
            }
            RoomMessage::ApplyPatch(reply) => {
                self.apply_patch().await?;
                let _ = reply.send(());
            }
            RoomMessage::Operation(operation, reply) => {
                let _ = reply.send(self.operate(operation).await?);
            }
            RoomMessage::Stateless(payload) => self.broadcast(|peer| peer.stateless(&payload)),
            RoomMessage::Disconnect(filter) => self.disconnect(&filter),
            RoomMessage::Shutdown(done) => {
                self.store().await?;
                let _ = done.send(());
                // The process is ending: what comes now is not taken and not acknowledged.
                std::future::pending::<()>().await;
            }
        }
        Ok(())
    }

    fn sync(&self, connection: ConnectionId, state_vector: &[u8]) {
        let Some(peer) = self.peers.get(&connection) else {
            return;
        };
        let Ok(theirs) = guard::state_vector(state_vector) else {
            return;
        };
        let txn = self.doc.transact();
        peer.outbox.sync_step1(&txn.state_vector().encode_v1());
        peer.outbox
            .sync_step2(&txn.encode_state_as_update_v1(&theirs));
    }

    /// `checkUpdateAgainstBindings` of `@prdm/collab`.
    fn spoofed(
        &self,
        structs: &[(u64, u32, u32)],
        deletes: &[(u64, u32, u32)],
        user: &str,
    ) -> Option<String> {
        let known = self.doc.transact().state_vector();
        let known = |client: u64| known.get(&ClientID::new(client));
        for &(client, from, to) in structs {
            let have = known(client);
            if from > have {
                return Some(format!(
                    "client {client}: update starts at clock {from} but the server only has {have} (missing dependency / pendingStructs)"
                ));
            }
            if to > have
                && self
                    .bindings
                    .get(&client)
                    .is_some_and(|bound| bound != user)
            {
                return Some(format!("client {client} is bound to a different user"));
            }
        }
        deletes.iter().find_map(|&(client, clock, len)| {
            let have = known(client);
            (u64::from(clock) + u64::from(len) > u64::from(have)).then(|| {
                format!(
                    "client {client}: delete set references clock range [{clock}, {}) beyond the server's known {have}",
                    u64::from(clock) + u64::from(len)
                )
            })
        })
    }

    /// Closes this document for a connection whose update is not taken.
    fn reject(&mut self, connection: ConnectionId) {
        if let Some(peer) = self.peers.get(&connection) {
            peer.outbox.close(RESET);
        }
        self.leave(connection);
    }

    /// Checks one update and applies it to the copy. Synchronous: `yrs` values do not cross awaits.
    fn take(&mut self, connection: ConnectionId, bytes: &[u8]) -> Result<Taken, Refusal> {
        let peer = self.peers.get(&connection).ok_or(Refusal::Gone)?;
        let limits = &self.shared.limits;
        if self.state_bytes > limits.state_bytes
            || self.body.get_string(&self.doc.transact()).len() > limits.rendered_bytes
        {
            return Err(Refusal::Rejected);
        }
        let update = guard::update(bytes).map_err(|_| Refusal::Rejected)?;
        let (structs, deletes) = ydoc::update_ranges(&update);
        let user = peer.user_id.clone();
        if let Some(reason) = self.spoofed(&structs, &deletes, &user) {
            return Err(Refusal::Spoofed(user, reason));
        }
        let connection_id = peer.connection_id.clone();
        let diff = {
            let mut txn = self.doc.transact_mut();
            // Half applied, the copy is not what is stored anymore.
            txn.apply_update(update)
                .map_err(|error| Refusal::Broken(Broken(error.to_string())))?;
            txn.encode_update_v1()
        };
        // What a client with nothing to say sends leaves no row.
        let row = (!structs.is_empty() || !deletes.is_empty()).then(|| {
            for &(client, _, _) in &structs {
                self.bindings.entry(client).or_insert_with(|| user.clone());
            }
            self.state_bytes += bytes.len();
            NewUpdate {
                agent: None,
                user_id: Some(user),
                connection_id: Some(connection_id),
                update: bytes.to_vec(),
                structs,
                deletes,
            }
        });
        // Two zero counts: the update added nothing.
        let diff = (diff != [0, 0]).then_some(diff);
        Ok(Taken { row, diff })
    }

    async fn write(&mut self, batch: Vec<(ConnectionId, Bytes)>) -> Result<(), Broken> {
        let mut rows = Vec::new();
        let mut diffs = Vec::new();
        let mut taken = Vec::new();
        for (connection, bytes) in batch {
            match self.take(connection, &bytes) {
                Ok(one) => {
                    taken.push(connection);
                    rows.extend(one.row);
                    diffs.extend(one.diff);
                }
                Err(Refusal::Gone) => {}
                Err(Refusal::Rejected) => self.reject(connection),
                Err(Refusal::Spoofed(user, reason)) => {
                    let action = "collab.update_rejected_spoofing";
                    self.audit(&user, action, "reason", reason).await;
                    self.reject(connection);
                }
                Err(Refusal::Broken(broken)) => return Err(broken),
            }
        }
        if !rows.is_empty() {
            self.seq = self
                .shared
                .store
                .append(&self.grant, self.seq, &rows)
                .await?;
            self.changed();
        }
        for diff in diffs {
            self.broadcast(|peer| peer.update(&diff));
        }
        for connection in taken {
            if let Some(peer) = self.peers.get(&connection) {
                peer.outbox.sync_status(true);
            }
        }
        Ok(())
    }

    /// Checks a write of the server and applies it to the copy. Synchronous: `yrs` values do not cross
    /// awaits. No row: nothing to store.
    fn take_server(
        &mut self,
        write: ServerWrite,
    ) -> Result<Result<Option<Taken>, Written>, Broken> {
        if write.if_seq.is_some_and(|seq| seq != self.seq) {
            return Ok(Err(Written::Moved));
        }
        // The guard too: these bytes come over the network, whoever sends them.
        let Ok(update) = guard::update(&write.update) else {
            return Ok(Err(Written::Refused));
        };
        let (structs, deletes) = ydoc::update_ranges(&update);
        let known = self.doc.transact().state_vector();
        // With a gap it would stay pending, and what is stored would not be what is shown.
        if structs
            .iter()
            .any(|&(client, from, _)| from > known.get(&ClientID::new(client)))
        {
            return Ok(Err(Written::Refused));
        }
        if structs.is_empty() && deletes.is_empty() {
            return Ok(Ok(None));
        }
        let diff = {
            let mut txn = self.doc.transact_mut();
            txn.apply_update(update)
                .map_err(|error| Broken(error.to_string()))?;
            txn.encode_update_v1()
        };
        let (user_id, agent) = match write.author {
            Author::User { user_id } => {
                for &(client, _, _) in &structs {
                    self.bindings
                        .entry(client)
                        .or_insert_with(|| user_id.clone());
                }
                (Some(user_id), None)
            }
            Author::Agent {
                agent_id,
                on_behalf_of,
            } => (
                None,
                Some(Agent {
                    agent_id,
                    on_behalf_of,
                }),
            ),
            Author::System => (None, None),
        };
        self.state_bytes += write.update.len();
        Ok(Ok(Some(Taken {
            row: Some(NewUpdate {
                user_id,
                agent,
                connection_id: None,
                update: write.update,
                structs,
                deletes,
            }),
            diff: Some(diff),
        })))
    }

    async fn server_write(&mut self, write: ServerWrite) -> Result<Written, Broken> {
        let Taken { row, diff } = match self.take_server(write)? {
            Ok(Some(taken)) => taken,
            Ok(None) => return Ok(Written::Applied),
            Err(refused) => return Ok(refused),
        };
        if let Some(row) = row {
            self.seq = self
                .shared
                .store
                .append_server(&self.grant, self.seq, row)
                .await?;
            self.changed();
        }
        if let Some(diff) = diff {
            self.broadcast(|peer| peer.update(&diff));
        }
        Ok(Written::Applied)
    }

    fn roots(&self) -> Roots<'_> {
        Roots {
            doc: &self.doc,
            fm: &self.fm,
            body: &self.body,
        }
    }

    /// The outer error costs the copy in memory, as a write that fails does.
    async fn operate(&mut self, operation: Operation) -> Result<Result<Value, Failure>, Broken> {
        Ok(match operation {
            Operation::Blame => self.blame().await,
            Operation::Quotes { anchors } => Ok(operations::quotes(self.roots(), &anchors)),
            Operation::Anchor {
                start_index,
                end_index,
            } => Ok(operations::anchor(self.roots(), start_index, end_index)),
            Operation::Capture { order } => operations::capture(self.roots(), &order),
            Operation::Restore { snapshot, user_id } => {
                match operations::restore(self.roots(), &snapshot) {
                    Ok(update) => self.apply_own(update, Author::User { user_id }).await?,
                    Err(failure) => Err(failure),
                }
            }
            Operation::Proposal {
                proposal,
                on_behalf_of,
                apply,
            } => match operations::proposal(self.roots(), &proposal) {
                Ok(Some(update)) if apply => {
                    let author = Author::Agent {
                        agent_id: AGENT_ACTOR_ID.into(),
                        on_behalf_of,
                    };
                    self.apply_own(update, author).await?
                }
                Ok(update) => Ok(json!({"applied": update.is_some()})),
                Err(failure) => Err(failure),
            },
            Operation::Draft {
                edits,
                set,
                unset,
                kind,
                on_behalf_of,
            } => match draft_edit::draft(self.roots(), &edits, &set, &unset, &kind) {
                Ok((Some(update), written)) => {
                    let author = Author::Agent {
                        agent_id: AGENT_ACTOR_ID.into(),
                        on_behalf_of,
                    };
                    self.apply_own(update, author).await?.map(|_| written)
                }
                Ok((None, refused)) => Ok(refused),
                Err(failure) => Err(failure),
            },
            Operation::Revert { edits, user_id } => {
                match draft_edit::revert(self.roots(), &edits) {
                    Ok(Some(update)) => self
                        .apply_own(update, Author::User { user_id })
                        .await?
                        .map(|_| json!({"reverted": true})),
                    Ok(None) => Ok(json!({"reverted": false})),
                    Err(failure) => Err(failure),
                }
            }
            Operation::Justify { ids, user_id } => match draft_edit::justify(self.roots(), &ids) {
                Ok((update, linked)) => self
                    .apply_own(update, Author::User { user_id })
                    .await?
                    .map(|_| json!({"justifiedBy": linked})),
                Err(failure) => Err(failure),
            },
        })
    }

    async fn blame(&mut self) -> Result<Value, Failure> {
        if let Some((_, known)) = self.blame.as_ref().filter(|(seq, _)| *seq == self.seq) {
            return Ok(known.clone());
        }
        let rows = self.shared.store.recorded(&self.grant).await;
        let rows = rows.map_err(|error| {
            tracing::error!(%error, "blame");
            Failure::Failed
        })?;
        let blame = operations::blame(self.roots(), &rows)?;
        self.blame = Some((self.seq, blame.clone()));
        Ok(blame)
    }

    /// Writes what an operation computed from the copy as it is now.
    async fn apply_own(
        &mut self,
        update: Vec<u8>,
        author: Author,
    ) -> Result<Result<Value, Failure>, Broken> {
        let write = ServerWrite {
            update,
            author,
            if_seq: Some(self.seq),
        };
        Ok(match self.server_write(write).await? {
            Written::Applied => Ok(json!({"applied": true})),
            Written::Moved | Written::Refused => Err(Failure::Invalid),
        })
    }

    async fn apply_patch(&mut self) -> Result<(), Broken> {
        let Some((loading, patch)) = self
            .shared
            .store
            .pending_patch(&self.grant, self.seq)
            .await?
        else {
            return Ok(());
        };
        let before = self.doc.transact().state_vector();
        let rows: Vec<_> = self.patch(&patch).into_iter().collect();
        self.seq = self
            .shared
            .store
            .loaded(loading, &self.grant, self.seq, &rows, true)
            .await?;
        if !rows.is_empty() {
            self.changed();
            let diff = self.doc.transact().encode_state_as_update_v1(&before);
            self.broadcast(|peer| peer.update(&diff));
        }
        Ok(())
    }

    fn disconnect(&mut self, filter: &Disconnect) {
        let gone: Vec<ConnectionId> = self
            .peers
            .iter()
            .filter(|(_, peer)| match filter {
                Disconnect::User(user) => *user == peer.user_id,
                Disconnect::Member { user_id, project } => {
                    *user_id == peer.user_id && *project == self.grant.name.project
                }
                Disconnect::Document(_) => true,
            })
            .map(|(connection, _)| *connection)
            .collect();
        for connection in gone {
            if let Some(peer) = self.peers.get(&connection) {
                if matches!(filter, Disconnect::User(_)) {
                    peer.outbox.disconnect();
                } else {
                    peer.outbox.close(CLOSED);
                }
            }
            self.leave(connection);
        }
    }

    fn presences(&self) -> Vec<u8> {
        let entries: Vec<_> = self
            .presence
            .iter()
            .map(|(client, (clock, state, _))| (*client, *clock, state.as_str()))
            .collect();
        protocol::awareness_entries(&entries)
    }

    /// One entry, already sanitized by the socket. The id of another connection is left alone.
    fn awareness(&mut self, connection: ConnectionId, update: &[u8]) {
        let Some((client, clock, state)) = protocol::awareness_entry(update) else {
            return;
        };
        // What a connection that left still had on the way would never be removed.
        if !self.peers.contains_key(&connection) {
            return;
        }
        match self.presence.get(&client) {
            Some((_, _, owner)) if *owner != connection => return,
            Some((known, _, _)) if *known > clock => return,
            Some(_) => {}
            None => {
                let held = self.presence.values().filter(|e| e.2 == connection).count();
                if held >= PRESENCES {
                    return;
                }
            }
        }
        if state == "null" {
            self.presence.remove(&client);
        } else {
            self.presence
                .insert(client, (clock, state.to_owned(), connection));
        }
        self.broadcast(|peer| peer.awareness(update));
    }

    /// Takes a connection out, and its presence with it.
    fn leave(&mut self, connection: ConnectionId) {
        if self.peers.remove(&connection).is_none() {
            return;
        }
        let gone: Vec<_> = self
            .presence
            .iter()
            .filter(|(_, (_, _, owner))| *owner == connection)
            .map(|(client, (clock, _, _))| (*client, clock + 1))
            .collect();
        if gone.is_empty() {
            return;
        }
        for (client, _) in &gone {
            self.presence.remove(client);
        }
        let entries: Vec<_> = gone.iter().map(|&(c, clock)| (c, clock, "null")).collect();
        let update = protocol::awareness_entries(&entries);
        self.broadcast(|peer| peer.awareness(&update));
    }
}
