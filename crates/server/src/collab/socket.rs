//! `GET /collab` (`register-collab-route.ts`): the upgrade is refused without an exact trusted
//! `Origin` and a signed session cookie; each document of the socket then asks for its own
//! permission, which is looked at again every [`Limits::revalidate`].
//!
//! [`crate::app`] does not mount it.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Instant,
};

use axum::{
    extract::{
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::{header, HeaderMap},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use bytes::Bytes;
use futures_util::{Sink, SinkExt, StreamExt};
use tokio::sync::mpsc;

use super::{
    actor::{ConnectionId, RoomMessage, Rooms},
    limits::{Limits, Seat, Usage},
    outbox::{Backlog, Outbox},
    permissions::{Access, DocumentName, Grant, Permissions},
    protocol::{self, ClientMessage},
};
use crate::{auth::SessionAuth, error::ApiError};

/// The close codes of Hocuspocus.
const RESET: (u16, &str) = (4205, "Reset Connection");
const TIMEOUT: (u16, &str) = (4408, "Connection Timeout");
const UNAUTHORIZED: (u16, &str) = (4401, "Unauthorized");

const CLOSED: &str = "Server closed the connection";

/// Frames waiting for a slow client before it is dropped.
const OUTBOX_FRAMES: usize = 256;

pub struct Collab<P, R> {
    pub auth: SessionAuth,
    /// `PRDM_TRUSTED_ORIGINS`: the `Origin` must be one of them, exactly.
    pub trusted_origins: Vec<String>,
    pub permissions: P,
    pub rooms: R,
    pub limits: Limits,
}

struct Shared<P, R> {
    collab: Collab<P, R>,
    usage: Usage,
    connections: AtomicU64,
}

pub fn router<P: Permissions, R: Rooms>(collab: Collab<P, R>) -> Router {
    Router::new()
        .route("/collab", get(upgrade::<P, R>))
        .with_state(Arc::new(Shared {
            collab,
            usage: Usage::default(),
            connections: AtomicU64::new(0),
        }))
}

/// Who the socket is, from its upgrade.
struct Identity {
    user_id: String,
    name: String,
    token: String,
}

async fn upgrade<P: Permissions, R: Rooms>(
    State(shared): State<Arc<Shared<P, R>>>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let trusted = match (origins.next(), origins.next()) {
        (Some(origin), None) => shared
            .collab
            .trusted_origins
            .iter()
            .any(|trusted| trusted.as_bytes() == origin.as_bytes()),
        _ => false,
    };
    if !trusted {
        return ApiError::forbidden().into_response();
    }
    let identity = match shared.collab.auth.socket_session(&headers).await {
        Ok((session, token)) => Identity {
            user_id: session.user_id,
            name: session.name,
            token,
        },
        Err(error) => return error.into_response(),
    };
    let size = shared.collab.limits.message_bytes;
    ws.max_message_size(size)
        .max_frame_size(size)
        .on_upgrade(move |socket| serve(shared, identity, socket))
}

/// The color `awareness.ts` gives a user.
fn color(user_id: &str) -> String {
    let hash = user_id.encode_utf16().fold(0_i32, |hash, unit| {
        hash.wrapping_mul(31).wrapping_add(unit.into())
    });
    format!("hsl({}, 70%, 50%)", hash.unsigned_abs() % 360)
}

/// A document of the socket that was let in.
struct Open {
    id: ConnectionId,
    grant: Grant,
    room: mpsc::Sender<RoomMessage>,
    outbox: Outbox,
    seat: Seat,
}

impl Open {
    async fn tell(&self, message: RoomMessage) -> bool {
        self.room.send(message).await.is_ok()
    }

    /// Closes this document; the socket and its other documents stay.
    async fn close(self, reason: &str) {
        self.outbox.close(reason);
        let connection = self.id;
        self.tell(RoomMessage::Leave { connection }).await;
    }
}

/// What a socket holds for documents that have not authenticated.
#[derive(Default)]
struct Queue {
    frames: HashMap<String, Vec<Bytes>>,
    bytes: usize,
    messages: usize,
}

impl Queue {
    /// `false` when a bound of `limits` is passed.
    fn push(&mut self, address: &str, frame: Bytes, limits: &Limits) -> bool {
        if !self.frames.contains_key(address) && self.frames.len() >= limits.queued_documents {
            return false;
        }
        self.bytes += frame.len();
        self.messages += 1;
        self.frames
            .entry(address.to_owned())
            .or_default()
            .push(frame);
        self.bytes <= limits.queued_bytes && self.messages <= limits.queued_messages
    }

    fn take(&mut self, address: &str) -> Vec<Bytes> {
        let frames = self.frames.remove(address).unwrap_or_default();
        self.bytes -= frames.iter().map(Bytes::len).sum::<usize>();
        self.messages -= frames.len();
        frames
    }
}

struct Socket<P, R> {
    shared: Arc<Shared<P, R>>,
    identity: Identity,
    color: String,
    frames: mpsc::Sender<Bytes>,
    backlog: Arc<Backlog>,
    open: HashMap<String, Open>,
    queue: Queue,
    authenticated: bool,
}

impl<P: Permissions, R: Rooms> Socket<P, R> {
    fn limits(&self) -> &Limits {
        &self.shared.collab.limits
    }

    /// One frame of the client. `Err` closes the socket with that code.
    async fn receive(&mut self, frame: Bytes) -> Result<(), (u16, &'static str)> {
        let Some((address, message)) = protocol::read(&frame) else {
            return Err(RESET);
        };
        if message == ClientMessage::Auth {
            return self.authenticate(address).await;
        }
        if self.open.contains_key(address) {
            self.forward(&frame).await;
            Ok(())
        } else if self
            .queue
            .push(address, frame.clone(), &self.shared.collab.limits)
        {
            Ok(())
        } else {
            Err(RESET)
        }
    }

    async fn authenticate(&mut self, address: &str) -> Result<(), (u16, &'static str)> {
        // A provider made again for the same document: it starts over.
        if let Some(previous) = self.open.remove(address) {
            let connection = previous.id;
            previous.tell(RoomMessage::Leave { connection }).await;
        }
        let queued = self.queue.take(address);
        let outbox = Outbox::new(address, self.frames.clone(), self.backlog.clone());
        let grant = match protocol::document_of(address).parse::<DocumentName>() {
            Ok(name) => self
                .shared
                .collab
                .permissions
                .grant(&self.identity.user_id, name)
                .await
                .unwrap_or_else(|error| {
                    tracing::error!(message = error.message(), "collab permission");
                    None
                }),
            Err(()) => None,
        };
        let room = match &grant {
            Some(grant) => self.shared.collab.rooms.open(grant).await,
            None => None,
        };
        let (Some(grant), Some(room)) = (grant, room) else {
            outbox.send(protocol::permission_denied(address));
            return Ok(());
        };
        self.authenticated = true;
        let read_only = grant.access == Access::ReadOnly;
        outbox.send(protocol::authenticated(address, read_only));
        let seat =
            self.shared
                .usage
                .seat(&self.identity.user_id, grant.name.document, self.limits());
        let seat = match seat {
            Ok(seat) => seat,
            Err((action, reason)) => {
                let user_id = self.identity.user_id.clone();
                let refused = RoomMessage::Refused {
                    user_id,
                    action,
                    reason,
                };
                // Losing the entry of the audit log must not keep the connection open.
                let _ = room.send(refused).await;
                outbox.close(CLOSED);
                return Ok(());
            }
        };
        let open = Open {
            id: self.shared.connections.fetch_add(1, Ordering::Relaxed),
            grant,
            room,
            outbox,
            seat,
        };
        let join = RoomMessage::Join {
            connection: open.id,
            user_id: self.identity.user_id.clone(),
            outbox: open.outbox.clone(),
        };
        if !open.tell(join).await {
            open.outbox.close(CLOSED);
            return Ok(());
        }
        let admitted = open.grant.clone();
        self.open.insert(address.to_owned(), open);
        // A revocation that committed while this was being let in may have told the room before it
        // joined. Both are looked at again now that it has: one that commits later finds it there.
        if !self.signed_in().await {
            return Err(UNAUTHORIZED);
        }
        let now = self
            .shared
            .collab
            .permissions
            .grant(&self.identity.user_id, admitted.name)
            .await;
        if !matches!(now, Ok(Some(ref grant)) if *grant == admitted) {
            if let Some(open) = self.open.remove(address) {
                open.close(CLOSED).await;
            }
            return Ok(());
        }
        for frame in queued {
            self.forward(&frame).await;
        }
        Ok(())
    }

    /// A frame for an open document.
    async fn forward(&mut self, frame: &Bytes) {
        let Some((address, message)) = protocol::read(frame) else {
            return;
        };
        let Some(open) = self.open.get(address) else {
            return;
        };
        let (connection, read_only) = (open.id, open.grant.access == Access::ReadOnly);
        let slice = |payload: &[u8]| frame.slice_ref(payload);
        let close = match message {
            ClientMessage::Auth => None,
            ClientMessage::SyncStep1(payload) => {
                let state_vector = slice(payload);
                let message = RoomMessage::SyncStep1 {
                    connection,
                    state_vector,
                };
                (!open.tell(message).await).then_some(CLOSED)
            }
            ClientMessage::SyncStep2(payload) if read_only => {
                let update = slice(payload);
                let message = RoomMessage::Offered { connection, update };
                (!open.tell(message).await).then_some(CLOSED)
            }
            ClientMessage::Update(_) if read_only => {
                open.outbox.sync_status(false);
                None
            }
            ClientMessage::SyncStep2(payload) | ClientMessage::Update(payload) => {
                match open.seat.update(&self.shared.collab.limits) {
                    Ok(()) => {
                        let update = slice(payload);
                        let message = RoomMessage::Update { connection, update };
                        (!open.tell(message).await).then_some(CLOSED)
                    }
                    Err((action, reason)) => {
                        let user_id = self.identity.user_id.clone();
                        open.tell(RoomMessage::Refused {
                            user_id,
                            action,
                            reason,
                        })
                        .await;
                        Some(RESET.1)
                    }
                }
            }
            ClientMessage::Awareness(payload) => {
                let update =
                    protocol::sanitize_awareness(payload, &self.identity.name, &self.color);
                match update {
                    Some(update) => {
                        let update = update.into();
                        let message = RoomMessage::Awareness { connection, update };
                        (!open.tell(message).await).then_some(CLOSED)
                    }
                    None => None,
                }
            }
            ClientMessage::QueryAwareness => {
                let message = RoomMessage::QueryAwareness { connection };
                (!open.tell(message).await).then_some(CLOSED)
            }
            // The channel only goes from the server to the client.
            ClientMessage::Stateless => {
                let user_id = self.identity.user_id.clone();
                open.tell(RoomMessage::Refused {
                    user_id,
                    action: "collab.stateless_rejected",
                    reason: String::new(),
                })
                .await;
                Some(CLOSED)
            }
            ClientMessage::Close => Some("provider_initiated"),
        };
        if let Some(reason) = close {
            if let Some(open) = self.open.remove(address) {
                open.close(reason).await;
            }
        }
    }

    /// Whether the session of the upgrade still stands. A doubt is a no.
    async fn signed_in(&self) -> bool {
        let user = self.shared.collab.auth.session_user(&self.identity.token);
        matches!(user.await, Ok(user) if user == self.identity.user_id)
    }

    /// The session and each permission again. A doubt closes.
    async fn revalidate(&mut self) -> Result<(), (u16, &'static str)> {
        if !self.signed_in().await {
            return Err(UNAUTHORIZED);
        }
        let collab = &self.shared.collab;
        let mut revoked = Vec::new();
        for (address, open) in &mut self.open {
            let granted = collab
                .permissions
                .grant(&self.identity.user_id, open.grant.name)
                .await;
            match granted {
                Ok(Some(grant)) => open.grant = grant,
                _ => revoked.push(address.clone()),
            }
        }
        for address in revoked {
            if let Some(open) = self.open.remove(&address) {
                open.close(CLOSED).await;
            }
        }
        Ok(())
    }
}

async fn write(
    mut sink: impl Sink<Message> + Unpin,
    mut frames: mpsc::Receiver<Bytes>,
    backlog: Arc<Backlog>,
) {
    while let Some(frame) = frames.recv().await {
        let len = frame.len();
        if sink.send(Message::Binary(frame)).await.is_err() {
            return;
        }
        backlog.sent(len);
    }
}

async fn serve<P: Permissions, R: Rooms>(
    shared: Arc<Shared<P, R>>,
    identity: Identity,
    socket: WebSocket,
) {
    let (sink, mut stream) = socket.split();
    let (frames, outgoing) = mpsc::channel(OUTBOX_FRAMES);
    let (stop, stopped) = tokio::sync::oneshot::channel::<Option<(u16, &'static str)>>();
    let backlog = Arc::<Backlog>::default();
    let written = backlog.clone();
    let writer = tokio::spawn(async move {
        let mut sink = sink;
        let code = tokio::select! {
            () = write(&mut sink, outgoing, written) => None,
            code = stopped => code.ok().flatten(),
        };
        if let Some((code, reason)) = code {
            let frame = CloseFrame {
                code,
                reason: reason.into(),
            };
            // A client that does not read is not waited for.
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(5),
                sink.send(Message::Close(Some(frame))),
            )
            .await;
        }
    });

    let color = color(&identity.user_id);
    let mut socket = Socket {
        shared,
        identity,
        color,
        frames,
        backlog: backlog.clone(),
        open: HashMap::new(),
        queue: Queue::default(),
        authenticated: false,
    };
    let opened = Instant::now();
    let mut heard = opened;
    let every = socket.limits().revalidate;
    let mut revalidate = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
    revalidate.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    let code = loop {
        let since = if socket.authenticated { heard } else { opened };
        let deadline = tokio::time::Instant::from_std(since + socket.limits().idle);
        let result = tokio::select! {
            message = stream.next() => match message {
                Some(Ok(Message::Binary(frame))) => {
                    heard = Instant::now();
                    socket.receive(frame).await
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => Ok(()),
                Some(Ok(Message::Text(_))) => Err(RESET),
                // Closed, broken or over the size limit.
                Some(Ok(Message::Close(_)) | Err(_)) | None => break None,
            },
            _ = revalidate.tick() => socket.revalidate().await,
            () = tokio::time::sleep_until(deadline) => Err(TIMEOUT),
            () = backlog.overflow.notified() => Err(RESET),
        };
        if let Err(code) = result {
            break Some(code);
        }
    };

    for (_, open) in socket.open.drain() {
        let connection = open.id;
        open.tell(RoomMessage::Leave { connection }).await;
    }
    let _ = stop.send(code);
    let _ = writer.await;
}
