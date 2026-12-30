//! The way from a document's actor back to one connection. It writes the frames, so the actor never
//! sees the wire format.

use std::sync::Arc;

use bytes::Bytes;
use tokio::sync::{mpsc, Notify};

use super::protocol;

/// One document of one socket, as its actor sees it. Every method returns at once, and `false` means
/// the connection is gone or too slow: drop it.
#[derive(Debug, Clone)]
pub struct Outbox {
    address: Arc<str>,
    frames: mpsc::Sender<Bytes>,
    /// Tells the socket it fell behind.
    overflow: Arc<Notify>,
}

// An actor may ignore the answer: a connection that fell behind is closed by its socket anyway.
#[allow(clippy::must_use_candidate)]
impl Outbox {
    pub(crate) fn new(address: &str, frames: mpsc::Sender<Bytes>, overflow: Arc<Notify>) -> Self {
        Self {
            address: address.into(),
            frames,
            overflow,
        }
    }

    pub(crate) fn send(&self, frame: Bytes) -> bool {
        let sent = self.frames.try_send(frame).is_ok();
        if !sent {
            self.overflow.notify_one();
        }
        sent
    }

    pub fn sync_step1(&self, state_vector: &[u8]) -> bool {
        self.send(protocol::sync_step1(&self.address, state_vector))
    }

    pub fn sync_step2(&self, update: &[u8]) -> bool {
        self.send(protocol::sync_step2(&self.address, update))
    }

    pub fn update(&self, update: &[u8]) -> bool {
        self.send(protocol::update(&self.address, update))
    }

    pub fn awareness(&self, update: &[u8]) -> bool {
        self.send(protocol::awareness(&self.address, update))
    }

    pub fn stateless(&self, payload: &str) -> bool {
        self.send(protocol::stateless(&self.address, payload))
    }

    /// Whether what the client sent is stored: what its "saved" indicator counts.
    pub fn sync_status(&self, saved: bool) -> bool {
        self.send(protocol::sync_status(&self.address, saved))
    }

    /// Drops the whole socket, so that the client connects again and sends what was not saved. A
    /// closed document it would not ask for again.
    pub(crate) fn disconnect(&self) {
        self.overflow.notify_one();
    }

    pub fn close(&self, reason: &str) -> bool {
        self.send(protocol::close(&self.address, reason))
    }
}
