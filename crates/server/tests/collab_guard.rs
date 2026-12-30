//! `support/collab_guard.rs` against hostile bytes: every way the v1 wire format can nest. Real Yjs updates
//! are in `collab_corpus.rs`, as is what the guard cannot stop.

#[path = "support/collab_guard.rs"]
mod guard;

use guard::{Rejected, MAX_DEPTH};
use yrs::encoding::write::Write;
use yrs::{ClientID, Doc, Options, Text, Transact};

const WORKER_STACK: usize = 2 << 20;

const JSON: u8 = 2;
const BINARY: u8 = 3;
const STRING: u8 = 4;
const EMBED: u8 = 5;
const FORMAT: u8 = 6;
const TYPE: u8 = 7;
const ANY: u8 = 8;
const DOC: u8 = 9;
const PARENT_SUB: u8 = 0x20;

/// One block of one client under the root `fm`, key `k`, then an empty delete set.
fn item(content_ref: u8, content: &[u8]) -> Vec<u8> {
    let mut out = vec![1, 1, 7, 0, PARENT_SUB | content_ref, 1];
    out.write_string("fm");
    out.write_string("k");
    out.extend_from_slice(content);
    out.push(0);
    out
}

/// `depth` arrays, or maps with the key `a`, one inside the other around a null.
fn nested(depth: usize, map: bool) -> Vec<u8> {
    let level: &[u8] = if map { &[118, 1, 1, b'a'] } else { &[117, 1] };
    let mut out = level.repeat(depth);
    out.push(126);
    out
}

fn any_item(value: &[u8]) -> Vec<u8> {
    item(ANY, &[&[1], value].concat())
}

#[test]
fn any_is_accepted_up_to_the_limit_and_rejected_beyond_it() {
    for map in [false, true] {
        assert!(guard::update(&any_item(&nested(MAX_DEPTH, map))).is_ok());
        for depth in [MAX_DEPTH + 1, 10_000, 500_000] {
            assert_eq!(
                guard::update(&any_item(&nested(depth, map))).err(),
                Some(Rejected::TooDeep),
                "{depth} {map}"
            );
        }
    }
    // Siblings do not add depth.
    let mut wide = vec![117, 100];
    wide.extend([117, 0].repeat(100));
    assert!(guard::update(&any_item(&wide)).is_ok());
    // The second value of a `ContentAny` is checked as the first one.
    let two = [&[2, 126][..], &nested(10_000, false)].concat();
    assert_eq!(
        guard::update(&item(ANY, &two)).err(),
        Some(Rejected::TooDeep)
    );
}

#[test]
fn content_the_schema_never_produces_is_rejected_whatever_is_inside() {
    let deep = nested(10_000, false);
    let json = "[".repeat(10_000);
    let text = |value: &str| {
        let mut out = Vec::new();
        out.write_string(value);
        out
    };
    let cases = [
        (JSON, [&[1], &text(&json)[..]].concat()),
        (BINARY, text("x")),
        (EMBED, text(&json)),
        (FORMAT, [text("bold"), text(&json)].concat()),
        (TYPE, vec![1]),
        // Sub-document: guid, then its options as `Any`.
        (DOC, [text("guid"), deep].concat()),
    ];
    for (content_ref, content) in cases {
        assert_eq!(
            guard::update(&item(content_ref, &content)).err(),
            Some(Rejected::Content(content_ref))
        );
    }
    // A parent given as an item id: only a nested type has one.
    let under_item = [1, 1, 7, 0, STRING, 0, 7, 0, 1, b'x', 0];
    assert_eq!(
        guard::update(&under_item).err(),
        Some(Rejected::NestedParent)
    );
}

/// The other recursion of `yrs` 0.28.2: deleting a type deletes what it holds, one stack frame per level.
#[test]
fn a_chain_of_nested_types_never_reaches_yrs() {
    let mut out = vec![1];
    out.write_var(10_000_u32);
    out.extend([7, 0, TYPE, 1, 2, b'f', b'm', 1]);
    for clock in 0..9_999_u32 {
        // A map inside the previous one.
        out.extend([TYPE, 0, 7]);
        out.write_var(clock);
        out.push(1);
    }
    out.extend([1, 7, 1, 0, 1]);
    assert_eq!(guard::update(&out).err(), Some(Rejected::Content(TYPE)));
}

#[test]
fn counts_clocks_and_leftovers_are_bounded() {
    let ok = item(STRING, &[1, b'x']);
    assert!(guard::update(&ok).is_ok());
    assert_eq!(
        guard::update(&[ok.clone(), vec![0]].concat()).err(),
        Some(Rejected::Malformed)
    );
    for end in 0..ok.len() {
        assert_eq!(
            guard::update(&ok[..end]).err(),
            Some(Rejected::Malformed),
            "{end}"
        );
    }
    let huge = [0xff, 0xff, 0xff, 0xff, 0x0f];
    // Clients, blocks, values of a `ContentAny`, entries of an array, ranges of a delete set.
    for update in [
        huge.to_vec(),
        [&[1][..], &huge, &[7, 0]].concat(),
        item(ANY, &huge),
        any_item(&[&[117][..], &huge].concat()),
        [&[0, 1, 7][..], &huge].concat(),
    ] {
        assert_eq!(
            guard::update(&update).err(),
            Some(Rejected::Malformed),
            "{update:?}"
        );
    }
    // Two sections of the same client.
    assert!(guard::update(&[2, 0, 7, 0, 0, 7, 0, 0]).is_err());
    // A clock past `u32`: `yrs` wraps it in release and panics in debug.
    let past = [&[1, 1, 7][..], &huge, &[0, 1, 0]].concat();
    assert_eq!(guard::update(&past).err(), Some(Rejected::Malformed));
    assert!(guard::update(&[&[0, 1, 7, 1][..], &huge, &[1, 0]].concat()).is_err());
    assert_eq!(guard::state_vector(&huge).err(), Some(Rejected::Malformed));
    assert!(guard::state_vector(&[1, 7, 3]).is_ok());
}

#[test]
fn awareness_json_is_bounded() {
    let message = |state: &str| {
        let mut out = vec![1, 7, 1];
        out.write_string(state);
        out
    };
    let deep = |depth| "[".repeat(depth) + &"]".repeat(depth);
    assert!(guard::awareness(&message("null")).is_ok());
    assert!(guard::awareness(&message(&deep(MAX_DEPTH))).is_ok());
    let quoted = format!(r#"{{"name":"\"{}","x":"\\"}}"#, "[{".repeat(100));
    assert!(guard::awareness(&message(&quoted)).is_ok());
    for state in [deep(MAX_DEPTH + 1), "{\"a\":".repeat(100_000)] {
        assert_eq!(
            guard::awareness(&message(&state)).err(),
            Some(Rejected::TooDeep)
        );
    }
    assert_eq!(
        guard::awareness(&[0xff, 0xff, 0x03]).err(),
        Some(Rejected::Malformed)
    );
}

/// Random bytes and damaged good ones: the guard answers, whatever they are.
#[test]
fn the_guard_never_panics() {
    let mut state = 0x2545_F491_4F6C_DD1D_u64;
    let mut below = move |n: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        usize::try_from(state % n as u64).expect("below n")
    };
    let good = [
        any_item(&nested(3, true)),
        item(STRING, &[2, b'a', b'b']),
        vec![0, 1, 7, 1, 0, 3],
    ];
    for round in 0..300_000 {
        let mut bytes = if round % 2 == 0 {
            (0..below(48))
                .map(|_| u8::try_from(below(256)).expect("a byte"))
                .collect()
        } else {
            good[round % good.len()].clone()
        };
        for _ in 0..below(4) {
            if !bytes.is_empty() {
                let at = below(bytes.len());
                bytes[at] = u8::try_from(below(256)).expect("a byte");
            }
        }
        let _ = guard::update(&bytes);
        let _ = guard::state_vector(&bytes);
        let _ = guard::awareness(&bytes);
    }
}

/// A long run of updates delivered backwards: what waits is retried from inside `apply_update`, which
/// calls itself.
#[test]
fn a_long_reversed_history_applies_on_a_worker_stack() {
    std::thread::Builder::new()
        .stack_size(WORKER_STACK)
        .spawn(|| {
            let source = Doc::with_options(Options::with_client_id(ClientID::new(1)));
            let other = Doc::with_options(Options::with_client_id(ClientID::new(2)));
            let text = source.get_or_insert_text("body");
            let theirs = other.get_or_insert_text("body");
            let mut updates = Vec::new();
            // Two clients that alternate, so each update depends on the other client's previous one.
            for i in 0..4_000 {
                let (from, to, at) = if i % 2 == 0 {
                    (&source, &other, &text)
                } else {
                    (&other, &source, &theirs)
                };
                let mut txn = from.transact_mut();
                let end = at.len(&txn);
                at.insert(&mut txn, end, "x");
                let update = txn.encode_update_v1();
                drop(txn);
                to.transact_mut()
                    .apply_update(guard::update(&update).expect("its own"))
                    .expect("applies");
                updates.push(update);
            }
            let late = Doc::new();
            let body = late.get_or_insert_text("body");
            for update in updates.iter().rev() {
                late.transact_mut()
                    .apply_update(guard::update(update).expect("its own"))
                    .expect("applies");
            }
            assert_eq!(body.len(&late.transact()), 4_000);
        })
        .expect("a thread")
        .join()
        .expect("no panic");
}
