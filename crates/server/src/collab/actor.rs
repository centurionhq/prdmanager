//! The live copy of a document: one task per open document, told what its connections send. What it
//! holds (a CRDT) is its own business; the socket only moves messages.

use std::future::Future;

use bytes::Bytes;
use tokio::sync::mpsc;

use super::permissions::Grant;

/// One document of one socket.
pub type ConnectionId = u64;

/// What a connection tells the actor of its document. The payloads are the ones of the protocol.
#[derive(Debug)]
pub enum RoomMessage {
    /// Frames for the connection go to `outbox`; a connection whose outbox is full is dropped.
    Join {
        connection: ConnectionId,
        user_id: String,
        outbox: mpsc::Sender<Bytes>,
    },
    /// The client's state vector: it wants what it lacks.
    SyncStep1 {
        connection: ConnectionId,
        state_vector: Bytes,
    },
    /// Changes of a connection that may write. A reader's never get here.
    Update {
        connection: ConnectionId,
        update: Bytes,
    },
    Awareness {
        connection: ConnectionId,
        update: Bytes,
    },
    Leave {
        connection: ConnectionId,
    },
}

pub trait Rooms: Send + Sync + 'static {
    /// The mailbox of the document's actor, which is started if it was not running. `None` when the
    /// document cannot be opened.
    fn open(&self, grant: &Grant)
        -> impl Future<Output = Option<mpsc::Sender<RoomMessage>>> + Send;
}
