//! Sequences of well-formed but hostile updates: origins, parents and clocks chosen among a few, so that
//! they collide. After each one the document must be sound (`check_integrity`), readable and storable.
//! `RELOAD=1` also asks that the stored state loads back into the same content.
#![no_main]

use arbitrary::{Result, Unstructured};
use libfuzzer_sys::fuzz_target;
use yrs::types::text::YChange;
use yrs::types::ToJson;
use yrs::updates::decoder::Decode;
use yrs::{
    Any, ClientID, Doc, GetString, IdSet, Map, OffsetKind, Options, ReadTxn, Snapshot, StateVector,
    Text, Transact, Update,
};

fn var(out: &mut Vec<u8>, mut n: u64) {
    while n >= 0x80 {
        out.push(n as u8 | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

fn string(out: &mut Vec<u8>, s: &str) {
    var(out, s.len() as u64);
    out.extend_from_slice(s.as_bytes());
}

const WORDS: [&str; 6] = ["a", "xyz", "\u{1f600}", "a\u{1f600}b", "title", "\u{1f600}\u{1f600}"];
const KEYS: [&str; 3] = ["k", "title", "body"];

/// Where each client is, as the document knows it: most ids should name something that exists.
type Known = [u32; 4];

fn clock(u: &mut Unstructured, below: u32) -> Result<u32> {
    if below > 0 && u.ratio(7, 8)? {
        u.int_in_range(0..=below - 1)
    } else {
        u.int_in_range(0..=below + 6)
    }
}

fn id(u: &mut Unstructured, out: &mut Vec<u8>, known: &Known) -> Result<()> {
    let client = u.int_in_range(1..=4)?;
    var(out, client as u64);
    var(out, clock(u, known[client - 1])?.into());
    Ok(())
}

fn block(u: &mut Unstructured, out: &mut Vec<u8>, nested: bool, known: &Known) -> Result<()> {
    let kind: u8 = u.int_in_range(0..=if nested { 11 } else { 8 })?;
    // GC and skip.
    if kind == 0 || kind == 1 {
        out.push(if kind == 0 { 0 } else { 10 });
        var(out, u.int_in_range(1..=4)?);
        return Ok(());
    }
    let content: u8 = match kind {
        2 => 1,          // deleted
        3..=5 => 4,      // string
        6..=8 => 8,      // any
        9 => 7,          // nested type
        10 => 6,         // format
        _ => 5,          // embed
    };
    let origin = u.ratio(2, 3)?;
    let right = u.ratio(1, 3)?;
    let sub = u.ratio(1, 3)?;
    out.push(content | u8::from(origin) << 7 | u8::from(right) << 6 | u8::from(sub) << 5);
    if origin {
        id(u, out, known)?;
    }
    if right {
        id(u, out, known)?;
    }
    if !origin && !right {
        if nested && u.ratio(1, 4)? {
            var(out, 0);
            id(u, out, known)?;
        } else {
            var(out, 1);
            string(out, u.choose(&["fm", "body"])?);
        }
        if sub {
            string(out, u.choose(&KEYS)?);
        }
    }
    match content {
        1 => var(out, u.int_in_range(1..=4)?),
        4 => string(out, u.choose(&WORDS)?),
        8 => {
            let n = u.int_in_range(1..=3)?;
            var(out, n);
            for _ in 0..n {
                out.push(119);
                string(out, u.choose(&WORDS)?);
            }
        }
        7 => var(out, u.int_in_range(0..=2)?), // array, map, text
        6 => {
            string(out, "b");
            string(out, u.choose(&["true", "null"])?);
        }
        _ => string(out, "1"),
    }
    Ok(())
}

fn update(u: &mut Unstructured, nested: bool, known: &Known) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let clients = u.int_in_range(0..=3)?;
    let first = u.int_in_range(1..=4_usize)?;
    var(&mut out, clients);
    for i in 0..clients {
        let n = u.int_in_range(1..=4)?;
        var(&mut out, n);
        let client = (first + i as usize - 1) % 4;
        var(&mut out, client as u64 + 1);
        let start = if u.ratio(3, 4)? {
            known[client]
        } else {
            clock(u, known[client])?
        };
        var(&mut out, start.into());
        for _ in 0..n {
            block(u, &mut out, nested, known)?;
        }
    }
    let deletes = u.int_in_range(0..=2)?;
    var(&mut out, deletes);
    for _ in 0..deletes {
        let client = u.int_in_range(1..=4)?;
        var(&mut out, client as u64);
        let n = u.int_in_range(1..=2)?;
        var(&mut out, n);
        for _ in 0..n {
            var(&mut out, clock(u, known[client - 1])?.into());
            var(&mut out, u.int_in_range(0..=6)?);
        }
    }
    Ok(out)
}

fn document(gc: bool) -> Doc {
    let mut options = Options::with_client_id(ClientID::new(99));
    options.offset_kind = OffsetKind::Utf16;
    options.skip_gc = !gc;
    let doc = Doc::with_options(options);
    doc.get_or_insert_map("fm");
    doc.get_or_insert_text("body");
    doc
}

fn content(doc: &Doc) -> (String, Any) {
    let body = doc.get_or_insert_text("body");
    let fm = doc.get_or_insert_map("fm");
    let txn = doc.transact();
    (body.get_string(&txn), fm.to_json(&txn))
}

/// What the server does with a document between two updates.
fn use_it(doc: &Doc) -> Vec<u8> {
    let body = doc.get_or_insert_text("body");
    let mut txn = doc.transact_mut();
    txn.check_integrity().unwrap_or_else(|e| panic!("{e}"));
    let now = txn.snapshot();
    let all = Snapshot::new(now.state_map.clone(), IdSet::default());
    let _ = body.diff_range(&mut txn, Some(&now), Some(&all), YChange::identity);
    let half = StateVector::from_iter(
        txn.state_vector()
            .iter()
            .map(|(&client, &clock)| (client, clock / 2)),
    );
    let _ = txn.encode_state_as_update_v1(&half);
    txn.encode_state_as_update_v1(&StateVector::default())
}

fuzz_target!(|data: &[u8]| {
    let reload = std::env::var_os("RELOAD").is_some();
    let trace = std::env::var_os("TRACE").is_some();
    let mut u = Unstructured::new(data);
    let run = |u: &mut Unstructured| -> Result<()> {
        let gc = u.arbitrary()?;
        // What the server's guard lets through, or everything.
        let nested = u.arbitrary()?;
        let doc = document(gc);
        for _ in 0..u.int_in_range(1..=12)? {
            if u.ratio(1, 8)? {
                // An edit of the server itself.
                let body = doc.get_or_insert_text("body");
                let fm = doc.get_or_insert_map("fm");
                let mut txn = doc.transact_mut();
                let len = body.len(&txn);
                // A hostile update can put values in the text; removing across one panics (in Yjs it
                // throws), so the server's own edits are only made on plain text.
                if len as usize != body.get_string(&txn).encode_utf16().count() {
                    continue;
                }
                let at = u.int_in_range(0..=len)?;
                let op = u.int_in_range(0..=2)?;
                if trace {
                    eprintln!("local op {op} at {at} of {len}, gc {gc}");
                }
                match op {
                    0 => body.insert(&mut txn, at, "s"),
                    1 if at < len => body.remove_range(&mut txn, at, (len - at).min(2)),
                    _ => {
                        fm.insert(&mut txn, *u.choose(&KEYS)?, "s");
                    }
                }
            } else {
                let sv = doc.transact().state_vector();
                let known = [1, 2, 3, 4].map(|c| sv.get(&ClientID::new(c)));
                let bytes = update(u, nested, &known)?;
                if trace {
                    eprintln!("update {bytes:?}, gc {gc}");
                }
                let Ok(parsed) = Update::decode_v1(&bytes) else {
                    continue;
                };
                // An `Err` here (an invalid parent) is the caller's cue to drop the document.
                if doc.transact_mut().apply_update(parsed).is_err() {
                    return Ok(());
                }
            }
            let state = use_it(&doc);
            if reload {
                let again = document(gc);
                again
                    .transact_mut()
                    .apply_update(Update::decode_v1(&state).expect("its own state decodes"))
                    .expect("its own state applies");
                use_it(&again);
                assert_eq!(content(&doc), content(&again), "the stored state differs");
            }
        }
        Ok(())
    };
    let _ = run(&mut u);
});
