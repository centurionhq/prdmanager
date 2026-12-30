//! The limits of a socket (`limits.ts`, and the pre-authentication bounds of Hocuspocus). The sizes of
//! the document itself are for its actor to hold: the socket does not know them.

use std::{
    collections::HashMap,
    hash::Hash,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};

use uuid::Uuid;

/// The defaults are those of the Node server.
#[derive(Debug, Clone)]
pub struct Limits {
    /// Bytes of one message of the websocket.
    pub message_bytes: usize,
    /// What a socket may have waiting for authentications, in bytes, messages and documents.
    pub queued_bytes: usize,
    pub queued_messages: usize,
    pub queued_documents: usize,
    /// Documents open at once, per user and per document.
    pub connections_per_user: usize,
    pub connections_per_document: usize,
    pub updates_per_second_per_user: u32,
    pub updates_per_second_per_document: u32,
    /// Without any message for this long the socket is closed; before the first authentication, this
    /// long after it opened.
    pub idle: Duration,
    /// How often a connection's session and permission are looked at again.
    pub revalidate: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            message_bytes: 1024 * 1024,
            queued_bytes: 5 * 1024 * 1024,
            queued_messages: 1000,
            queued_documents: 100,
            connections_per_user: 20,
            connections_per_document: 50,
            updates_per_second_per_user: 30,
            updates_per_second_per_document: 100,
            idle: Duration::from_secs(60),
            revalidate: Duration::from_secs(60),
        }
    }
}

/// A fixed window of one second per key.
#[derive(Debug)]
struct Rates<K>(HashMap<K, (Instant, u32)>);

impl<K: Eq + Hash> Rates<K> {
    fn take(&mut self, key: K, max: u32, now: Instant) -> bool {
        const WINDOW: Duration = Duration::from_secs(1);
        // Past windows say nothing: without this every key ever seen would stay.
        if self.0.len() >= 1024 {
            self.0.retain(|_, (start, _)| now - *start < WINDOW);
        }
        let (start, count) = self.0.entry(key).or_insert((now, 0));
        if now - *start >= WINDOW {
            (*start, *count) = (now, 0);
        }
        *count = count.saturating_add(1);
        *count <= max
    }
}

#[derive(Debug)]
struct Counts {
    users: HashMap<String, usize>,
    documents: HashMap<Uuid, usize>,
    user_updates: Rates<String>,
    document_updates: Rates<Uuid>,
}

/// What all the sockets of the server share.
#[derive(Debug, Clone)]
pub struct Usage(Arc<Mutex<Counts>>);

impl Default for Usage {
    fn default() -> Self {
        Self(Arc::new(Mutex::new(Counts {
            users: HashMap::new(),
            documents: HashMap::new(),
            user_updates: Rates(HashMap::new()),
            document_updates: Rates(HashMap::new()),
        })))
    }
}

/// One open document of one user, counted until it is dropped.
#[derive(Debug)]
pub struct Seat {
    usage: Usage,
    user: String,
    document: Uuid,
}

impl Usage {
    fn counts(&self) -> MutexGuard<'_, Counts> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Counts one more open document.
    ///
    /// # Errors
    /// When the user or the document has no room for it: the audit action and reason.
    pub fn seat(
        &self,
        user: &str,
        document: Uuid,
        limits: &Limits,
    ) -> Result<Seat, (&'static str, String)> {
        let mut counts = self.counts();
        let of_user = counts.users.get(user).copied().unwrap_or(0);
        let of_document = counts.documents.get(&document).copied().unwrap_or(0);
        let max = limits.connections_per_document;
        if of_document >= max {
            let reason = format!("{} > {max}", of_document + 1);
            return Err(("collab.limit_connections_per_document", reason));
        }
        let max = limits.connections_per_user;
        if of_user >= max {
            let reason = format!("{} > {max}", of_user + 1);
            return Err(("collab.limit_connections_per_user", reason));
        }
        counts.users.insert(user.to_owned(), of_user + 1);
        counts.documents.insert(document, of_document + 1);
        Ok(Seat {
            usage: self.clone(),
            user: user.to_owned(),
            document,
        })
    }
}

impl Seat {
    /// Counts one update.
    ///
    /// # Errors
    /// When the user or the document is past its rate: the audit action and reason.
    pub fn update(&self, limits: &Limits) -> Result<(), (&'static str, String)> {
        let now = Instant::now();
        let mut counts = self.usage.counts();
        let max = limits.updates_per_second_per_user;
        if !counts.user_updates.take(self.user.clone(), max, now) {
            return Err(("collab.limit_update_rate_user", format!("> {max}/s")));
        }
        let max = limits.updates_per_second_per_document;
        if !counts.document_updates.take(self.document, max, now) {
            return Err(("collab.limit_update_rate_document", format!("> {max}/s")));
        }
        Ok(())
    }
}

fn release<K: Eq + Hash>(counts: &mut HashMap<K, usize>, key: &K) {
    if let Some(count) = counts.get_mut(key) {
        *count -= 1;
        if *count == 0 {
            counts.remove(key);
        }
    }
}

impl Drop for Seat {
    fn drop(&mut self) {
        let mut counts = self.usage.counts();
        release(&mut counts.users, &self.user);
        release(&mut counts.documents, &self.document);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connections_and_updates_are_bounded_and_a_seat_is_given_back() {
        let limits = Limits {
            connections_per_user: 1,
            connections_per_document: 2,
            updates_per_second_per_user: 2,
            ..Limits::default()
        };
        let (usage, document) = (Usage::default(), Uuid::from_u128(1));
        let ana = usage.seat("ana", document, &limits).unwrap();
        assert!(usage.seat("ana", Uuid::from_u128(2), &limits).is_err());
        let _bea = usage.seat("bea", document, &limits).unwrap();
        assert!(usage.seat("eva", document, &limits).is_err());

        assert!(ana.update(&limits).is_ok() && ana.update(&limits).is_ok());
        assert!(ana.update(&limits).is_err());
        drop(ana);
        assert!(usage.seat("eva", document, &limits).is_ok());
    }
}
