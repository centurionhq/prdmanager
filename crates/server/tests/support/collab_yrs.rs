//! What the collaboration prototype and the cross corpus share: the document as the Node server creates
//! it, and `decodeUpdateRanges` of `@prdm/collab` written over `yrs`.

use crate::collab_guard::{self, Rejected};
use yrs::{ClientID, Doc, MapRef, OffsetKind, Options, ReadTxn, TextRef, Update};

/// Explicit and 32-bit, as Yjs: `yrs` picks 53-bit identifiers on its own.
#[must_use]
pub fn document(client: u32) -> (Doc, MapRef, TextRef) {
    let mut options = Options::with_client_id(ClientID::new(client.into()));
    options.offset_kind = OffsetKind::Utf16;
    options.skip_gc = true;
    let doc = Doc::with_options(options);
    let fm = doc.get_or_insert_map("fm");
    let body = doc.get_or_insert_text("body");
    (doc, fm, body)
}

/// `(client, from, to)` of the structs and `(client, clock, len)` of the delete set, sorted.
///
/// `Update::state_vector` is not the upper bound here: it leaves out every client whose first block does
/// not start at clock 0, which is any incremental update.
#[must_use]
#[allow(clippy::type_complexity)]
pub fn update_ranges(update: &Update) -> (Vec<(u64, u32, u32)>, Vec<(u64, u32, u32)>) {
    let mut structs: Vec<_> = update
        .insertions(true)
        .iter()
        .filter_map(|(client, ranges)| {
            let from = ranges.iter().map(|range| range.start).min()?;
            let to = ranges.iter().map(|range| range.end).max()?;
            Some((client.get(), from, to))
        })
        .collect();
    let mut deletes: Vec<_> = update
        .delete_set()
        .iter()
        .flat_map(|(client, ranges)| {
            ranges
                .iter()
                .map(|range| (client.get(), range.start, range.end - range.start))
        })
        .collect();
    structs.sort_unstable();
    deletes.sort_unstable();
    (structs, deletes)
}

/// # Errors
/// When the guard rejects the bytes: not a v1 update of the document schema.
pub fn decode(bytes: &[u8]) -> Result<Update, Rejected> {
    collab_guard::update(bytes)
}

/// Whether applying `update` would change nothing: `Y.snapshotContainsUpdate`, which the server uses to
/// acknowledge the second sync step of a read-only connection.
#[must_use]
#[allow(dead_code)]
pub fn contains<T: ReadTxn>(txn: &T, update: &Update) -> bool {
    let known = txn.state_vector();
    let removed = txn.snapshot().delete_set;
    let (structs, deletes) = update_ranges(update);
    structs
        .iter()
        .all(|&(client, _, to)| to <= known.get(&ClientID::new(client)))
        && deletes.iter().all(|&(client, clock, len)| {
            (clock..clock + len)
                .all(|at| removed.contains(&yrs::ID::new(ClientID::new(client), at)))
        })
}
