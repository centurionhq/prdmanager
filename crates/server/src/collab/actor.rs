//! The live copy of a document: one task per open document, told what its connections send. What it
//! holds (a CRDT) is its own business; the socket only moves messages.

use std::future::Future;

use bytes::Bytes;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use super::{
    operations::{Failure, Operation},
    outbox::Outbox,
    permissions::Grant,
};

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
    /// The whole document and the `seq` it is at.
    Read(oneshot::Sender<(Vec<u8>, i32)>),
    /// A change of the Node server, or of an agent through it.
    Write(ServerWrite, oneshot::Sender<Written>),
    /// The engine left a patch in the database: take it now.
    ApplyPatch(oneshot::Sender<()>),
    /// What a route asks about the document, or does to it.
    Operation(
        Operation,
        oneshot::Sender<Result<serde_json::Value, Failure>>,
    ),
    /// To whoever has the document open.
    Stateless(String),
    Disconnect(Disconnect),
    /// The process is stopping: store what is held, answer, and take nothing else.
    Shutdown(oneshot::Sender<()>),
}

/// Who a write of the server is attributed to.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum Author {
    User {
        user_id: String,
    },
    Agent {
        agent_id: String,
        on_behalf_of: String,
    },
    System,
}

/// An update computed from a [`RoomMessage::Read`].
#[derive(Debug)]
pub struct ServerWrite {
    pub update: Vec<u8>,
    pub author: Author,
    /// Write only if the document is still at this `seq`.
    pub if_seq: Option<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Written {
    Applied,
    /// `if_seq` no longer held: nothing was written.
    Moved,
    /// Not an update this document can take: nothing was written.
    Refused,
}

/// The connections to close.
#[derive(Debug, Clone)]
pub enum Disconnect {
    /// A session ended: the sockets of the user are dropped, and have to sign in again.
    User(String),
    /// Removed from a project, or given another role in it.
    Member { user_id: String, project: Uuid },
    /// The document was archived.
    Document(Uuid),
}

pub trait Rooms: Send + Sync + 'static {
    /// The mailbox of the document's actor, which is started if it was not running. `None` when the
    /// document cannot be opened.
    fn open(&self, grant: &Grant)
        -> impl Future<Output = Option<mpsc::Sender<RoomMessage>>> + Send;
}
