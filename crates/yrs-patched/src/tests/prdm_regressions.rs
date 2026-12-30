//! prdm: one test per fix of this copy, see UPSTREAM.md.

use crate::updates::decoder::Decode;
use crate::{
    ClientID, Doc, GetString, Map, OffsetKind, Options, ReadTxn, StateVector, Transact, Update,
};

/// A document as the server creates it, with the roots `fm` (a map) and `body` (a text).
fn document(gc: bool) -> Doc {
    let mut options = Options::with_client_id(ClientID::new(99));
    options.offset_kind = OffsetKind::Utf16;
    options.skip_gc = !gc;
    let doc = Doc::with_options(options);
    doc.get_or_insert_map("fm");
    doc.get_or_insert_text("body");
    doc
}

/// Applies the updates one by one, checking the document after each.
fn apply_checked(updates: &[&[u8]]) {
    for gc in [false, true] {
        let doc = document(gc);
        for (i, bytes) in updates.iter().enumerate() {
            let update = Update::decode_v1(bytes).expect("well formed");
            doc.transact_mut()
                .apply_update(update)
                .expect("it applies");
            let txn = doc.transact_mut();
            txn.check_integrity()
                .unwrap_or_else(|e| panic!("gc {}, update {}: {}", gc, i, e));
            assert!(!txn.encode_state_as_update_v1(&StateVector::default()).is_empty());
            let _ = txn.get_text("body").map(|t| t.get_string(&txn));
            let _ = txn.get_map("fm").map(|m| m.len(&txn));
        }
    }
}

/// Origins that point into other lists left the map entry `title` on a freed item.
#[test]
fn origins_from_different_lists() {
    apply_checked(&[
        &[
            2, 1, 1, 0, 100, 4, 3, 3, 120, 121, 122, 4, 4, 0, 200, 4, 9, 3, 0, 1, 117, 1, 119, 1,
            118, 161, 4, 15, 2, 104, 3, 1, 1, 117, 1, 119, 1, 118, 33, 1, 2, 102, 109, 5, 116, 105,
            116, 108, 101, 2, 0,
        ],
        &[
            1, 2, 4, 0, 33, 1, 2, 102, 109, 1, 107, 2, 1, 1, 4, 98, 111, 100, 121, 3, 0,
        ],
        &[
            1, 1, 2, 0, 36, 1, 2, 102, 109, 5, 116, 105, 116, 108, 101, 1, 97, 0,
        ],
    ]);
}
