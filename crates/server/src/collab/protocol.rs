//! The frames of `@hocuspocus/provider` 4.7.0: a document address, a message type, its payload, in
//! the variable-length encoding of `lib0`. Reading never panics and never allocates what a length
//! only claims.

use bytes::Bytes;

const SYNC: u64 = 0;
const AWARENESS: u64 = 1;
const AUTH: u64 = 2;
const QUERY_AWARENESS: u64 = 3;
const STATELESS: u64 = 5;
const CLOSE: u64 = 7;
const SYNC_STATUS: u64 = 8;

const SYNC_STEP_1: u64 = 0;
const SYNC_STEP_2: u64 = 1;
const SYNC_UPDATE: u64 = 2;

const AUTH_TOKEN: u64 = 0;
const AUTH_DENIED: u64 = 1;
const AUTH_OK: u64 = 2;

const MAX_AWARENESS_BYTES: usize = 2048;

/// What a client sends about one document.
#[derive(Debug, PartialEq, Eq)]
pub enum ClientMessage<'a> {
    /// The token is not used: the cookie of the upgrade says who it is.
    Auth,
    SyncStep1(&'a [u8]),
    SyncStep2(&'a [u8]),
    Update(&'a [u8]),
    Awareness(&'a [u8]),
    QueryAwareness,
    Stateless,
    Close,
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn var(&mut self) -> Option<u64> {
        let mut value = 0_u64;
        for shift in (0..64).step_by(7) {
            let (&byte, rest) = self.0.split_first()?;
            self.0 = rest;
            value |= u64::from(byte & 0x7f) << shift;
            if byte < 0x80 {
                return Some(value);
            }
        }
        None
    }

    fn bytes(&mut self) -> Option<&'a [u8]> {
        let len = usize::try_from(self.var()?).ok()?;
        let (bytes, rest) = self.0.split_at_checked(len)?;
        self.0 = rest;
        Some(bytes)
    }

    fn text(&mut self) -> Option<&'a str> {
        std::str::from_utf8(self.bytes()?).ok()
    }
}

/// The address of a frame and its message. `None` for anything a client has no business sending.
#[must_use]
pub fn read(frame: &[u8]) -> Option<(&str, ClientMessage<'_>)> {
    let mut reader = Reader(frame);
    let address = reader.text()?;
    let message = match reader.var()? {
        SYNC => {
            let step = reader.var()?;
            let payload = reader.bytes()?;
            match step {
                SYNC_STEP_1 => ClientMessage::SyncStep1(payload),
                SYNC_STEP_2 => ClientMessage::SyncStep2(payload),
                SYNC_UPDATE => ClientMessage::Update(payload),
                _ => return None,
            }
        }
        AWARENESS => ClientMessage::Awareness(reader.bytes()?),
        AUTH => (reader.var()? == AUTH_TOKEN).then_some(ClientMessage::Auth)?,
        QUERY_AWARENESS => ClientMessage::QueryAwareness,
        STATELESS => ClientMessage::Stateless,
        CLOSE => ClientMessage::Close,
        _ => return None,
    };
    Some((address, message))
}

/// The document of an address: a session-aware provider appends `\0<session>`.
#[must_use]
pub fn document_of(address: &str) -> &str {
    address.split_once('\0').map_or(address, |(name, _)| name)
}

fn put_var(out: &mut Vec<u8>, mut value: u64) {
    while value >= 0x80 {
        out.push(value.to_le_bytes()[0] | 0x80);
        value >>= 7;
    }
    out.push(value.to_le_bytes()[0]);
}

fn put_bytes(out: &mut Vec<u8>, bytes: &[u8]) {
    put_var(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

fn frame(address: &str, kind: u64, body: impl FnOnce(&mut Vec<u8>)) -> Bytes {
    let mut out = Vec::new();
    put_bytes(&mut out, address.as_bytes());
    put_var(&mut out, kind);
    body(&mut out);
    out.into()
}

fn sync(address: &str, step: u64, payload: &[u8]) -> Bytes {
    frame(address, SYNC, |out| {
        put_var(out, step);
        put_bytes(out, payload);
    })
}

#[must_use]
pub fn sync_step1(address: &str, state_vector: &[u8]) -> Bytes {
    sync(address, SYNC_STEP_1, state_vector)
}

#[must_use]
pub fn sync_step2(address: &str, update: &[u8]) -> Bytes {
    sync(address, SYNC_STEP_2, update)
}

#[must_use]
pub fn update(address: &str, update: &[u8]) -> Bytes {
    sync(address, SYNC_UPDATE, update)
}

#[must_use]
pub fn awareness(address: &str, update: &[u8]) -> Bytes {
    frame(address, AWARENESS, |out| put_bytes(out, update))
}

#[must_use]
pub fn authenticated(address: &str, read_only: bool) -> Bytes {
    let scope = if read_only { "readonly" } else { "read-write" };
    frame(address, AUTH, |out| {
        put_var(out, AUTH_OK);
        put_bytes(out, scope.as_bytes());
    })
}

/// The one refusal: it never says why.
#[must_use]
pub fn permission_denied(address: &str) -> Bytes {
    frame(address, AUTH, |out| {
        put_var(out, AUTH_DENIED);
        put_bytes(out, b"permission-denied");
    })
}

#[must_use]
pub fn stateless(address: &str, payload: &str) -> Bytes {
    frame(address, STATELESS, |out| put_bytes(out, payload.as_bytes()))
}

/// Closes one document of the socket, not the socket.
#[must_use]
pub fn close(address: &str, reason: &str) -> Bytes {
    frame(address, CLOSE, |out| put_bytes(out, reason.as_bytes()))
}

#[must_use]
pub fn sync_status(address: &str, saved: bool) -> Bytes {
    frame(address, SYNC_STATUS, |out| put_var(out, u64::from(saved)))
}

/// An awareness update of `(client, clock, state)` entries.
pub(crate) fn awareness_entries(entries: &[(u64, u64, &str)]) -> Vec<u8> {
    let mut out = Vec::new();
    put_var(&mut out, entries.len() as u64);
    for (client, clock, state) in entries {
        put_var(&mut out, *client);
        put_var(&mut out, *clock);
        put_bytes(&mut out, state.as_bytes());
    }
    out
}

/// The `(client, clock, state)` of an update of one entry.
pub(crate) fn awareness_entry(update: &[u8]) -> Option<(u64, u64, &str)> {
    let mut reader = Reader(update);
    if reader.var()? != 1 {
        return None;
    }
    let entry = (reader.var()?, reader.var()?, reader.text()?);
    reader.0.is_empty().then_some(entry)
}

/// `awareness.ts`: the one entry of a client, with only its `cursor` and `selection`, and the name and
/// color the server says. `None` drops the message: not exactly one entry, not an object, or too big.
#[must_use]
pub fn sanitize_awareness(update: &[u8], name: &str, color: &str) -> Option<Vec<u8>> {
    let (client, clock, sent) = awareness_entry(update)?;
    let sent: serde_json::Value = serde_json::from_str(sent).ok()?;
    // `null` is a client leaving.
    let state = if sent.is_null() {
        sent
    } else {
        let mut kept: serde_json::Map<_, _> = sent
            .as_object()?
            .iter()
            .filter(|(key, _)| matches!(key.as_str(), "cursor" | "selection"))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if serde_json::to_string(&kept).ok()?.len() > MAX_AWARENESS_BYTES {
            return None;
        }
        kept.insert("name".into(), name.into());
        kept.insert("color".into(), color.into());
        kept.insert(
            "user".into(),
            serde_json::json!({ "name": name, "color": color }),
        );
        kept.into()
    };
    Some(awareness_entries(&[(client, clock, &state.to_string())]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(state: &str) -> Vec<u8> {
        let mut out = vec![1, 7, 3];
        put_bytes(&mut out, state.as_bytes());
        out
    }

    #[test]
    fn a_frame_that_claims_more_than_it_holds_is_refused() {
        assert_eq!(
            read(&[1, b'd', 0, 2, 2, 8, 9]),
            Some(("d", ClientMessage::Update(&[8, 9])))
        );
        for bad in [
            &[][..],
            &[200],
            &[1, b'd'],
            &[1, b'd', 0, 2, 9, 1],
            &[0xff; 11],
            &[
                1, b'd', 0, 2, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 1,
            ],
            &[1, b'd', 6, 0],
            &[1, b'd', 2, 2, 0],
        ] {
            assert_eq!(read(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn awareness_keeps_the_cursor_and_takes_the_name_from_the_server() {
        let sent = entry(r#"{"cursor":1,"name":"Fake","user":{"name":"Fake"},"x":2}"#);
        let kept = sanitize_awareness(&sent, "Ana", "red").unwrap();
        let text = String::from_utf8_lossy(&kept);
        assert!(
            text.contains(r#""cursor":1"#) && text.contains("Ana"),
            "{text}"
        );
        assert!(!text.contains("Fake") && !text.contains("\"x\""), "{text}");

        assert_eq!(
            sanitize_awareness(&entry("null"), "Ana", "red"),
            Some(entry("null"))
        );
        let big = entry(&format!(r#"{{"cursor":"{}"}}"#, "a".repeat(3000)));
        let two = [&[2][..], &sent[1..], &sent[1..]].concat();
        for bad in [&big, &two, &entry("[1]"), &entry(&"[".repeat(10_000))] {
            assert_eq!(sanitize_awareness(bad, "Ana", "red"), None);
        }
    }
}
