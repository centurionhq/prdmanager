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

/// A client listed twice repeated its clocks: the second block overwrote the first one, which was still
/// linked into the text (use-after-free).
#[test]
fn a_client_listed_twice() {
    let twice = [
        2, 1, 1, 0, 4, 1, 4, b'b', b'o', b'd', b'y', 1, b'a', //
        1, 1, 0, 4, 1, 4, b'b', b'o', b'd', b'y', 1, b'b', 0,
    ];
    assert!(Update::decode_v1(&twice).is_err());
}

/// The same overlap, built without the decoder: integration leaves known clocks alone.
#[test]
fn overlapping_blocks_of_one_client() {
    let first = [1, 1, 1, 0, 4, 1, 4, b'b', b'o', b'd', b'y', 2, b'a', b'b', 0];
    let second = [1, 1, 1, 1, 4, 1, 4, b'b', b'o', b'd', b'y', 2, b'c', b'd', 0];
    let mut update = Update::decode_v1(&first).expect("well formed");
    let other = Update::decode_v1(&second).expect("well formed");
    for (client, blocks) in other.blocks.clients {
        update
            .blocks
            .clients
            .get_mut(&client)
            .expect("the same client")
            .extend(blocks);
    }
    let doc = document(false);
    doc.transact_mut()
        .apply_update(update)
        .expect("it applies");
    let txn = doc.transact_mut();
    txn.check_integrity().expect("sound");
}

/// Clocks past `u32::MAX` wrapped around in release (and panicked in debug).
#[test]
fn clocks_past_the_end_of_u32() {
    // One block of client 1 at clock `u32::MAX`, three characters long.
    let structs = [
        1, 1, 1, 0xff, 0xff, 0xff, 0xff, 0x0f, 4, 1, 4, b'b', b'o', b'd', b'y', 3, b'a', b'b', b'c',
        0,
    ];
    assert!(Update::decode_v1(&structs).is_err());
    // A delete range of client 1 starting at `u32::MAX`, two long.
    let deletes = [0, 1, 1, 1, 0xff, 0xff, 0xff, 0xff, 0x0f, 2];
    assert!(Update::decode_v1(&deletes).is_err());
}

/// `Any::decode` recursed once per level of its input, without a limit.
#[test]
fn any_nested_past_the_limit() {
    use crate::encoding::read::Cursor;
    use crate::Any;
    // One-element arrays, one inside the other, and a null.
    let nested = |levels: usize| {
        let mut bytes = [117, 1].repeat(levels);
        bytes.push(126);
        bytes
    };
    let decode = |bytes: Vec<u8>| {
        std::thread::Builder::new()
            .stack_size(2 << 20) // as a tokio worker
            .spawn(move || Any::decode(&mut Cursor::new(&bytes)).is_ok())
            .expect("a thread")
            .join()
            .expect("no panic")
    };
    assert!(decode(nested(128)));
    assert!(!decode(nested(129)));
    assert!(!decode(nested(1_000_000)));
}

/// Deleting (and collecting) a type recursed once per level of the types inside it.
#[test]
fn deleting_deeply_nested_types() {
    use crate::{Array, ArrayPrelim};
    for gc in [false, true] {
        std::thread::Builder::new()
            .stack_size(2 << 20) // as a tokio worker
            .spawn(move || {
                let doc = document(gc);
                let root = doc.get_or_insert_array("a");
                let mut txn = doc.transact_mut();
                let mut inner = root.push_back(&mut txn, ArrayPrelim::default());
                for _ in 0..30_000 {
                    inner = inner.push_back(&mut txn, ArrayPrelim::default());
                }
                drop(txn);
                root.remove(&mut doc.transact_mut(), 0);
                doc.transact_mut().check_integrity().expect("sound");
            })
            .expect("a thread")
            .join()
            .expect("no panic");
    }
}

/// A block split because part of it was already known says both its parent and its origin, and they can
/// disagree: `fm` had those clocks and the update says `body`. Found by `fuzz/`.
#[test]
fn a_split_block_that_names_another_list() {
    apply_checked(&[
        &[1, 1, 4, 3, 4, 1, 2, 102, 109, 1, 97, 0],
        &[
            3, 4, 4, 2, 1, 1, 4, 98, 111, 100, 121, 4, 0, 1, 0, 1, 0, 1, 1, 1, 0, 0, 1, 1, 2, 0, 0,
            1, 0,
        ],
    ]);
}

/// A few bytes declaring billions of entries made the decoder reserve them before reading any.
#[test]
fn a_huge_declared_count_is_not_reserved() {
    use crate::encoding::read::Error;
    // One client with `u32::MAX` blocks, and nothing after.
    let update = [1, 0xff, 0xff, 0xff, 0xff, 0x0f, 1, 0];
    assert!(matches!(
        Update::decode_v1(&update),
        Err(Error::EndOfBuffer(_))
    ));
}

/// A client id over 53 bits panicked in debug builds; release keeps the low 53.
#[test]
fn a_client_id_past_53_bits() {
    let update = [
        1, 1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0, 4, 1, 4, b'b', b'o', b'd',
        b'y', 1, b'a', 0,
    ];
    assert!(Update::decode_v1(&update).is_ok());
}

/// The offset of a block was computed in `i32`: from clock 2^31 on it was pushed at the start of the
/// list without the hole before it, and the next search in that list underflowed.
#[test]
fn a_clock_past_i32_max() {
    apply_checked(&[
        // Client 1, clock 2^31, "a" in `body`.
        &[1, 1, 1, 0x80, 0x80, 0x80, 0x80, 0x08, 4, 1, 4, b'b', b'o', b'd', b'y', 1, b'a', 0],
        &[1, 1, 1, 0, 4, 1, 4, b'b', b'o', b'd', b'y', 1, b'b', 0],
    ]);
}

/// JSON content was decoded with one string more than it was encoded with, so a pending update holding
/// it could not be read back: encoding the state panicked.
#[test]
fn pending_json_content() {
    let pending = [1, 1, 1, 5, 2, 1, 4, b'b', b'o', b'd', b'y', 1, 1, b'1', 0];
    let update = Update::decode_v1(&pending).expect("one string, as declared");
    let doc = document(false);
    doc.transact_mut().apply_update(update).expect("it applies");
    let state = doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    assert!(Update::decode_v1(&state).is_ok());
}

/// An item longer than one split in a map leaves an older value alive. Deleting and collecting the type
/// that holds the map freed its neighbours under it. Only with garbage collection and nested types.
#[test]
fn collecting_a_type_with_a_live_older_value() {
    apply_checked(&[&[
        3, 3, 4, 0, 39, 0, 1, 0, 1, 107, 0, 0, 1, 0, 2, 3, 1, 0, 39, 1, 4, 98, 111, 100, 121, 4, 98, 111, 100, 121, 1, 228, 4, 0, 4, 3, 8, 240, 159, 152, 128, 240, 159, 152, 128, 0, 1, 4, 2, 0, 168, 1, 1, 1, 119, 1, 97, 232, 1, 0, 1, 0, 1, 119, 1, 97, 0, 1, 0, 1, 0,
    ]]);
}
