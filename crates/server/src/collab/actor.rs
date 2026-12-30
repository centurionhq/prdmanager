//! The live copy of a document: one task per open document, told what its connections send. What it
//! holds (a CRDT) is its own business; the socket only moves messages.

use std::future::Future;

use bytes::Bytes;
use tokio::sync::{mpsc, oneshot};

use super::{outbox::Outbox, permissions::Grant};

/// One document of one socket.
pub type ConnectionId = u64;

/// What a connection tells the actor of its document. The payloads are the ones of the protocol.
#[derive(Debug)]
pub enum RoomMessage {
    Join {
        connection: ConnectionId,
        user_id: String,
        outbox: Outbox,
    },
    /// The client's state vector: the actor answers with what it lacks and with its own.
    SyncStep1 {
        connection: ConnectionId,
        state_vector: Bytes,
    },
    /// Changes of a connection that may write (a sync step 2 or an update). The actor stores them
    /// before it sends them to anyone, and then answers with `sync_status`.
    Update {
        connection: ConnectionId,
        update: Bytes,
    },
    /// A reader's sync step 2: never applied. The actor only answers whether it held anything new.
    Offered {
        connection: ConnectionId,
        update: Bytes,
    },
    /// One entry, already sanitized. An id another connection holds is ignored; the ids of a
    /// connection leave with it.
    Awareness {
        connection: ConnectionId,
        update: Bytes,
    },
    QueryAwareness {
        connection: ConnectionId,
    },
    Leave {
        connection: ConnectionId,
    },
    /// Something the socket turned away, for the audit log.
    Refused {
        user_id: String,
        action: &'static str,
        reason: String,
    },
    /// The process is stopping: store what is held, answer, and take nothing else.
    Shutdown(oneshot::Sender<()>),
}

pub trait Rooms: Send + Sync + 'static {
    /// The mailbox of the document's actor, which is started if it was not running. `None` when the
    /// document cannot be opened.
    fn open(&self, grant: &Grant)
        -> impl Future<Output = Option<mpsc::Sender<RoomMessage>>> + Send;
}
