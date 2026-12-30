//! The way from a document's actor back to one connection. It writes the frames, so the actor never
//! sees the wire format.

use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};

use bytes::Bytes;
use tokio::sync::{mpsc, Notify};

use super::protocol;

/// Past this many bytes waiting, a socket takes no more: with one more frame, what a client that does
/// not read can make the server hold. Frames alone would let each be a whole document.
const BACKLOG_BYTES: usize = 32 * 1024 * 1024;

/// What the documents of one socket have waiting for it.
#[derive(Debug, Default)]
pub(crate) struct Backlog {
    bytes: AtomicUsize,
    /// Tells the socket it fell behind.
    pub(crate) overflow: Notify,
}

impl Backlog {
    /// A frame reached the client.
    pub(crate) fn sent(&self, len: usize) {
        self.bytes.fetch_sub(len, Ordering::Relaxed);
    }
}

/// One document of one socket, as its actor sees it. Every method returns at once, and `false` means
/// the connection is gone or too slow: drop it.
#[derive(Debug, Clone)]
pub struct Outbox {
    address: Arc<str>,
    frames: mpsc::Sender<Bytes>,
    backlog: Arc<Backlog>,
}

// An actor may ignore the answer: a connection that fell behind is closed by its socket anyway.
#[allow(clippy::must_use_candidate)]
impl Outbox {
    pub(crate) fn new(address: &str, frames: mpsc::Sender<Bytes>, backlog: Arc<Backlog>) -> Self {
        Self {
            address: address.into(),
            frames,
            backlog,
        }
    }

    pub(crate) fn send(&self, frame: Bytes) -> bool {
        let len = frame.len();
        let room = self.backlog.bytes.fetch_add(len, Ordering::Relaxed) <= BACKLOG_BYTES;
        let sent = room && self.frames.try_send(frame).is_ok();
        if !sent {
            self.backlog.sent(len);
            self.backlog.overflow.notify_one();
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
        self.backlog.overflow.notify_one();
    }

    pub fn close(&self, reason: &str) -> bool {
        self.send(protocol::close(&self.address, reason))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_socket_that_does_not_read_holds_a_bounded_number_of_bytes() {
        let (frames, mut outgoing) = mpsc::channel(256);
        let backlog = Arc::new(Backlog::default());
        let outbox = Outbox::new("d", frames, backlog.clone());
        let frame = Bytes::from(vec![0; BACKLOG_BYTES / 2]);
        // The last one goes whole, however big: a document is never cut.
        assert!((0..3).all(|_| outbox.send(frame.clone())));
        assert!(!outbox.send(frame.clone()));

        backlog.sent(outgoing.try_recv().unwrap().len());
        assert!(outbox.send(frame));
    }
}
