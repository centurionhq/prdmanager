//! SDD-179, go/no-go (WO-1325): random editing histories cross Yjs and `yrs` in both directions. The Yjs
//! half is `support/collab_corpus_peer.mjs`; it needs `node` and `npm ci`. Every comparison is counted
//! under a name, and the report (`--nocapture`) prints the counts.
//!
//! The memory of large documents is measured apart, because it reads the resident size of the process:
//! `cargo test -p prdm-server --test collab_corpus memory -- --ignored --nocapture`.

#[path = "support/collab_guard.rs"]
#[allow(dead_code)]
mod collab_guard;
#[path = "support/collab_yrs.rs"]
mod collab_yrs;

use std::collections::BTreeMap;
use std::io::Write as _;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::process::{Command, Stdio};
use std::time::Instant;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use yrs::types::text::{ChangeKind, YChange};
use yrs::updates::{decoder::Decode, encoder::Encode};
use yrs::{
    Any, Assoc, Doc, GetString, IdSet, IndexedSequence, Map, MapRef, Out, ReadTxn, Snapshot,
    StateVector, StickyIndex, Text, TextRef, Transact, Update,
};

const SEEDS: u32 = 120;
/// How many times `crossed_origins` replays its updates.
const DOCUMENTS: u32 = 2_000;

fn node(request: &Value) -> Value {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let mut child = Command::new("node")
        .args([
            "--expose-gc",
            "--max-old-space-size=4096",
            "--import",
            "tsx",
            "--conditions=@prdm/source",
        ])
        .arg("crates/server/tests/support/collab_corpus_peer.mjs")
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("node is on the PATH");
    child
        .stdin
        .take()
        .expect("piped")
        .write_all(request.to_string().as_bytes())
        .expect("node reads the request");
    let output = child.wait_with_output().expect("node ends");
    assert!(
        output.status.success(),
        "the Node peer failed (is `npm ci` done?):\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("the reply is JSON")
}

fn bytes(value: &Value) -> Vec<u8> {
    STANDARD
        .decode(value.as_str().expect("base64 text"))
        .expect("base64")
}

fn list(value: &Value) -> &[Value] {
    value.as_array().expect("a list")
}

fn number(value: &Value) -> u64 {
    value.as_u64().expect("a number")
}

#[derive(Default)]
struct Tally(BTreeMap<&'static str, (u32, u32)>);

impl Tally {
    /// `(compared, different)` under `name`.
    fn check(&mut self, name: &'static str, same: bool) {
        let entry = self.0.entry(name).or_default();
        entry.0 += 1;
        entry.1 += u32::from(!same);
    }

    fn different(&self, name: &str) -> u32 {
        self.0.get(name).expect("compared at least once").1
    }
}

struct Copy {
    doc: Doc,
    fm: MapRef,
    body: TextRef,
}

impl Copy {
    fn new(client: u32) -> Self {
        let (doc, fm, body) = collab_yrs::document(client);
        Self { doc, fm, body }
    }

    fn apply(&self, update: &[u8]) {
        self.doc
            .transact_mut()
            .apply_update(collab_yrs::decode(update).expect("the guard lets a real update through"))
            .expect("the update applies");
    }

    fn state(&self) -> Vec<u8> {
        self.doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default())
    }

    fn projection(&self) -> Value {
        let txn = self.doc.transact();
        let fm: serde_json::Map<String, Value> = self
            .fm
            .iter(&txn)
            .map(|(key, value)| match value {
                Out::Any(any) => (key.to_owned(), to_json(&any)),
                _ => panic!("nested type under {key}"),
            })
            .collect();
        json!({ "fm": fm, "body": self.body.get_string(&txn) })
    }

    /// `(client, clock, deleted)` of every UTF-16 unit of the body, as `computeBlame` walks them in Yjs.
    /// `yrs` keeps the item list private; this goes through the two-snapshot text diff.
    fn units(&self) -> Vec<Value> {
        let mut txn = self.doc.transact_mut();
        let now = txn.snapshot();
        let nothing_deleted = Snapshot::new(now.state_map.clone(), IdSet::default());
        let all = self.body.diff_range(
            &mut txn,
            Some(&now),
            Some(&nothing_deleted),
            YChange::identity,
        );
        let live = self.body.diff_range(
            &mut txn,
            Some(&now),
            Some(&Snapshot::default()),
            YChange::identity,
        );
        let units = |out: &Out, change: &YChange| {
            let Out::Any(Any::String(text)) = out else {
                panic!("only text")
            };
            let (client, clock) = (change.id.client.get(), change.id.clock);
            (0..u32::try_from(text.encode_utf16().count()).expect("short"))
                .map(move |i| (client, clock + i))
        };
        let mut alive = live.iter().flat_map(|chunk| {
            let change = chunk
                .ychange
                .as_ref()
                .expect("every live chunk is an addition");
            units(&chunk.insert, change)
        });
        let mut out = Vec::new();
        for chunk in &all {
            match &chunk.ychange {
                Some(change) if change.kind == ChangeKind::Removed => {
                    out.extend(units(&chunk.insert, change).map(|(c, k)| json!([c, k, true])));
                }
                _ => {
                    let Out::Any(Any::String(text)) = &chunk.insert else {
                        panic!("only text")
                    };
                    for _ in 0..text.encode_utf16().count() {
                        let (c, k) = alive.next().expect("the same live text");
                        out.push(json!([c, k, false]));
                    }
                }
            }
        }
        out
    }

    /// The item behind each frontmatter key, for per-field blame. The only public way found: quote the key
    /// (feature `weak`) into a throwaway copy and ask the quote where it starts.
    fn field_ids(&self) -> Value {
        use yrs::Map as _;
        let scratch = Copy::new(9);
        scratch.apply(&self.state());
        let probe = scratch.doc.get_or_insert_map("probe");
        let keys: Vec<String> = {
            let txn = scratch.doc.transact();
            scratch.fm.keys(&txn).map(str::to_owned).collect()
        };
        let mut ids = serde_json::Map::new();
        for key in keys {
            let mut txn = scratch.doc.transact_mut();
            let link = scratch.fm.link(&txn, &key).expect("the key is there");
            let quote = probe.insert(&mut txn, key.as_str(), link);
            let id = quote.start_id().expect("an item");
            ids.insert(key, json!([id.client.get(), id.clock]));
        }
        Value::Object(ids)
    }
}

fn to_json(any: &Any) -> Value {
    match any {
        Any::Bool(value) => json!(value),
        Any::String(value) => json!(value.as_ref()),
        Any::Number(n) => n.as_i64().map_or_else(|| json!(n.as_f64()), |i| json!(i)),
        Any::Array(items) => items.iter().map(to_json).collect(),
        other => panic!("not a frontmatter value: {other:?}"),
    }
}

fn same_ranges(update: &Value) -> bool {
    let (structs, deletes) =
        collab_yrs::update_ranges(&collab_yrs::decode(&bytes(&update["update"])).expect("v1"));
    let mut js_structs: Vec<_> = list(&update["structRanges"])
        .iter()
        .map(|r| (number(&r["client"]), number(&r["from"]), number(&r["to"])))
        .collect();
    let mut js_deletes: Vec<_> = list(&update["deleteRanges"])
        .iter()
        .map(|r| (number(&r["client"]), number(&r["clock"]), number(&r["len"])))
        .collect();
    js_structs.sort_unstable();
    js_deletes.sort_unstable();
    let wide = |v: Vec<(u64, u32, u32)>| -> Vec<(u64, u64, u64)> {
        v.into_iter()
            .map(|(c, a, b)| (c, a.into(), b.into()))
            .collect()
    };
    (wide(structs), wide(deletes)) == (js_structs, js_deletes)
}

/// Deterministic edits of Rust on top of a history, at character boundaries.
fn edit_in_rust(copy: &Copy, seed: u32) -> Vec<Value> {
    let mut state = seed.wrapping_mul(2_654_435_761) | 1;
    let mut below = move |n: usize| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state as usize % n
    };
    (0..12)
        .map(|step| {
            let text = copy.body.get_string(&copy.doc.transact());
            let mut at = vec![0_u32];
            for c in text.chars() {
                let next = at[at.len() - 1] + u32::try_from(c.len_utf16()).expect("1 or 2");
                at.push(next);
            }
            let mut txn = copy.doc.transact_mut();
            if step % 3 == 2 && at.len() > 1 {
                let from = below(at.len() - 1);
                let to = (from + 1 + below(8)).min(at.len() - 1);
                copy.body
                    .remove_range(&mut txn, at[from], at[to] - at[from]);
            } else {
                copy.body
                    .insert(&mut txn, at[below(at.len())], "Rust 🦀 ñ\n");
            }
            if step % 4 == 0 {
                copy.fm.insert(&mut txn, "status", "approved");
                copy.fm.insert(&mut txn, "timestamp", 1_798_700_000_000_f64);
                copy.fm.remove(&mut txn, "title");
            }
            let update = txn.encode_update_v1();
            drop(txn);
            let (structs, deletes) =
                collab_yrs::update_ranges(&collab_yrs::decode(&update).expect("its own"));
            json!({
                "update": STANDARD.encode(update),
                "structRanges": structs.iter().map(|&(client, from, to)| json!({ "client": client, "from": from, "to": to })).collect::<Vec<_>>(),
                "deleteRanges": deletes.iter().map(|&(client, clock, len)| json!({ "client": client, "clock": clock, "len": len })).collect::<Vec<_>>(),
            })
        })
        .collect()
}

/// One history in Rust; returns what Yjs has to read back.
#[allow(clippy::too_many_lines)] // one history, start to end
fn cross(history: &Value, tally: &mut Tally) -> Value {
    let seed = u32::try_from(number(&history["seed"])).expect("small");
    for update in list(&history["updates"]) {
        tally.check("update ranges (client updates)", same_ranges(update));
    }
    for update in list(&history["extra"]) {
        tally.check(
            "update ranges (merged with gaps, sync step 2)",
            same_ranges(update),
        );
    }

    // What else a client sends: the guard has to let all of it through.
    for update in list(&history["collected"]) {
        tally.check("guard: updates of a client that collects garbage", {
            collab_yrs::decode(&bytes(update)).is_ok()
        });
    }
    tally.check(
        "guard: state vector",
        collab_guard::state_vector(&bytes(&history["vector"])).is_ok(),
    );
    tally.check(
        "guard: awareness with a cursor",
        collab_guard::awareness(&bytes(&history["awareness"])).is_ok(),
    );

    let updates: Vec<Vec<u8>> = list(&history["updates"])
        .iter()
        .map(|u| bytes(&u["update"]))
        .collect();
    let copy = Copy::new(4001);
    let mut applied = 0;
    let (mut points, mut anchors) = (Vec::new(), Vec::new());
    for point in list(&history["points"]) {
        let after = usize::try_from(number(&point["after"])).expect("small");
        for update in &updates[applied..after] {
            copy.apply(update);
        }
        applied = after;
        tally.check(
            "projection midway",
            copy.projection() == point["projection"],
        );

        let js = bytes(&point["snapshot"]);
        let decoded = Snapshot::decode_v1(&js).expect("a Yjs snapshot");
        let restored = Copy::new(8);
        let mut writer = yrs::updates::encoder::EncoderV1::new();
        copy.doc
            .transact()
            .encode_state_from_snapshot(&decoded, &mut writer)
            .expect("gc is off");
        restored.apply(&yrs::updates::encoder::Encoder::to_vec(writer));
        tally.check(
            "snapshot written by Yjs, restored in Rust",
            restored.projection() == point["projection"],
        );
        let own = copy.doc.transact().snapshot();
        tally.check("snapshot bytes", own.encode_v1() == js);
        tally.check("snapshot value", own == decoded);
        points.push(json!({ "snapshot": STANDARD.encode(own.encode_v1()), "projection": point["projection"] }));

        for theirs in list(&point["anchors"]) {
            let index = u32::try_from(number(&theirs["index"])).expect("small");
            let txn = copy.doc.transact();
            let made = copy.body.sticky_index(&txn, index, Assoc::After);
            tally.check("anchor: yrs has one at this index", made.is_some());
            let encoded = made.map(|m| m.encode_v1());
            drop(txn);
            tally.check(
                "anchor bytes",
                encoded.as_deref() == Some(&bytes(&theirs["encoded"])[..]),
            );
            if let Some(encoded) = encoded {
                anchors.push((encoded, theirs["atEnd"].clone()));
            }
        }
    }
    for update in &updates[applied..] {
        copy.apply(update);
    }
    tally.check(
        "final projection",
        copy.projection() == history["projection"],
    );
    tally.check("state bytes", copy.state() == bytes(&history["state"]));

    for point in list(&history["points"]) {
        for anchor in list(&point["anchors"]) {
            let index = StickyIndex::decode_v1(&bytes(&anchor["encoded"])).expect("a Yjs anchor");
            let at = index.get_offset(&copy.doc.transact()).map(|o| o.index);
            tally.check(
                "anchor written by Yjs, resolved in Rust",
                json!(at) == anchor["atEnd"],
            );
        }
    }

    // Delivery out of order: what waits for its predecessors is integrated when they arrive.
    let reversed = Copy::new(10);
    for update in updates.iter().rev() {
        reversed.apply(update);
    }
    let late = reversed.projection();
    tally.check("applied in reverse order", late == history["projection"]);
    tally.check(
        "reverse order: frontmatter",
        late["fm"] == history["projection"]["fm"],
    );
    tally.check(
        "reverse order: body",
        late["body"] == history["projection"]["body"],
    );
    let waiting = {
        let txn = reversed.doc.transact();
        txn.store().pending_update().is_some() || txn.store().pending_ds().is_some()
    };
    tally.check("reverse order: nothing left pending", !waiting);
    // The same document after receiving the whole state once more, as a client that syncs again.
    reversed.apply(&copy.state());
    tally.check(
        "reverse order: healed by a full sync",
        reversed.projection() == history["projection"],
    );

    tally.check("blame: body items", json!(copy.units()) == history["units"]);
    tally.check(
        "blame: frontmatter items",
        copy.field_ids() == history["fieldIds"],
    );

    let state = copy.state();
    let edits = edit_in_rust(&copy, seed);
    json!({
        "seed": seed,
        "state": STANDARD.encode(state),
        "projection": history["projection"],
        "points": points,
        "anchors": anchors.iter().map(|(encoded, at)| json!({ "encoded": STANDARD.encode(encoded), "atEnd": at })).collect::<Vec<_>>(),
        "edits": edits,
        "edited": copy.projection(),
    })
}

#[test]
fn random_histories_cross_both_ways() {
    let histories = node(&json!({ "command": "generate", "seeds": SEEDS }));
    let mut tally = Tally::default();
    let cases: Vec<Value> = list(&histories)
        .iter()
        .map(|history| cross(history, &mut tally))
        .collect();
    let back = node(&json!({ "command": "check", "cases": cases }));
    let mut failures: BTreeMap<String, u32> = BTreeMap::new();
    for case in list(&back) {
        for failure in list(&case["failures"]) {
            *failures
                .entry(failure.as_str().expect("text").to_owned())
                .or_default() += 1;
        }
    }
    for (name, (compared, different)) in &tally.0 {
        println!("{name}: {different} different of {compared}");
    }
    println!("read back in Yjs: {failures:?}");

    assert!(failures.is_empty(), "{failures:?}");
    for name in tally.0.keys() {
        // Same content, other bytes: `yrs` orders the clients of a delete set and a state vector its own way.
        if !matches!(*name, "snapshot bytes" | "state bytes") {
            assert_eq!(tally.different(name), 0, "{name}");
        }
    }
}

#[test]
fn surrogate_pairs_cut_in_half() {
    let cases = node(&json!({ "command": "surrogates" }));
    let mut different = Vec::new();
    for case in list(&cases) {
        let label = case["label"].as_str().expect("text");
        let outcome = catch_unwind(AssertUnwindSafe(|| {
            let copy = Copy::new(11);
            copy.apply(&bytes(&case["seed"]));
            copy.apply(&bytes(&case["update"]));
            copy.projection()["body"].clone()
        }));
        if let Ok(body) = outcome {
            println!(
                "{label}: Yjs editor {} peer {} yrs {body}",
                case["editor"], case["peer"]
            );
            if body != case["peer"] {
                different.push(label.to_owned());
            }
        } else {
            println!("{label}: yrs panics");
            different.push(label.to_owned());
        }
    }
    println!("different: {different:?}");
    assert!(different.is_empty(), "{different:?}");
}

/// Bytes a client can send. Each case runs in a child process because a failure can take the process.
#[test]
fn damaged_updates() {
    match std::env::var("DAMAGED_CHILD").as_deref() {
        Ok("fuzz") => return damage(),
        Ok("utf8") => return not_utf8(),
        Ok("nested") => return deeply_nested(true),
        Ok("unguarded") => return deeply_nested(false),
        Ok("origins") => return crossed_origins(),
        _ => {}
    }
    let mut survived = Vec::new();
    for mode in ["fuzz", "utf8", "nested", "unguarded", "origins"] {
        // Reading freed memory faults in most processes, not in all: the seeds of the hash maps of `yrs`
        // change the heap. That one is run until it does.
        let attempts = if mode == "origins" { 40 } else { 1 };
        let run = || {
            Command::new(std::env::current_exe().expect("the test binary"))
                .args(["damaged_updates", "--exact", "--nocapture"])
                .env("DAMAGED_CHILD", mode)
                // glibc overwrites what is freed, so garbage is what gets read.
                .env("MALLOC_PERTURB_", "165")
                .output()
                .expect("the child runs")
        };
        let mut child = run();
        for _ in 1..attempts {
            if !child.status.success() {
                break;
            }
            child = run();
        }
        let out = String::from_utf8_lossy(&child.stdout);
        if let Some(last) = out.lines().rfind(|l| l.contains("damaged updates")) {
            println!("{last}");
        }
        println!("{mode}: the child ended with {}", child.status);
        survived.push(child.status.success());
    }
    // Pinned defect of `yrs`: without the guard the nested update overflows the stack, which
    // `catch_unwind` cannot stop. The last one read freed memory until `crates/yrs-patched`.
    assert_eq!(
        survived,
        [true, true, true, false, true],
        "revisit docs/model/collab-go-no-go.md"
    );
}

/// A 20 KB update holding 10 000 arrays one inside the other: `Any::decode` of `yrs` 0.28.2 recurses
/// without a limit. On 2 MiB of stack, as a tokio worker.
fn deeply_nested(guarded: bool) {
    let copy = Copy::new(15);
    copy.fm.insert(
        &mut copy.doc.transact_mut(),
        "k",
        Any::from(vec![Any::Null]),
    );
    let update = copy.state();
    // An array of one item (117, 1), then null (126).
    let at = update
        .windows(3)
        .position(|w| w == [117, 1, 126])
        .expect("the array");
    let mut deep = update[..at].to_vec();
    deep.extend([117, 1].repeat(10_000));
    deep.extend_from_slice(&update[at + 2..]);
    std::thread::Builder::new()
        .stack_size(2 << 20)
        .spawn(move || {
            if guarded {
                assert!(collab_yrs::decode(&deep).is_err());
            } else {
                assert!(Update::decode_v1(&deep).is_ok());
            }
        })
        .expect("a thread")
        .join()
        .expect("no panic");
}

/// Three updates one editor can send: the guard passes them and so does `checkUpdateAgainstBindings` (no
/// clock past what the server has). The roots and contents are those of the schema; the origins reach into
/// parts of the document they should not, and the second rewrites clocks of the first. `yrs` 0.28.2 then
/// read freed memory; `crates/yrs-patched` discards the items that cross lists. Shrunk from random updates;
/// without `MALLOC_PERTURB_` it usually went unnoticed, which is worse. The same bytes are in
/// `collab_battery.mjs`.
fn crossed_origins() {
    let updates: [&[u8]; 3] = [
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
    ];
    // Whether a freed item is read again in a way that faults depends on the heap: many documents in one
    // process, and it does.
    for _ in 0..DOCUMENTS {
        let copy = Copy::new(99);
        for bytes in updates {
            let update = collab_yrs::decode(bytes).expect("the guard passes it");
            let known = copy.doc.transact().state_vector();
            let (structs, deletes) = collab_yrs::update_ranges(&update);
            assert!(deletes.is_empty());
            assert!(structs
                .iter()
                .all(|&(client, from, _)| from <= known.get(&yrs::ClientID::new(client))));
            copy.apply(bytes);
            assert_ne!(copy.state(), [] as [u8; 0]);
            let _ = (
                copy.body.get_string(&copy.doc.transact()),
                copy.fm.len(&copy.doc.transact()),
            );
        }
    }
}

/// One well-formed update whose text is not UTF-8.
fn not_utf8() {
    let copy = Copy::new(13);
    copy.body
        .insert(&mut copy.doc.transact_mut(), 0, "AAAAAAAA");
    let mut update = copy.state();
    let at = update
        .windows(8)
        .position(|w| w == b"AAAAAAAA")
        .expect("the text");
    update[at..at + 8].fill(0xff);
    assert!(Update::decode_v1(&update).is_err(), "accepted non UTF-8");
}

fn damage() {
    let histories = node(&json!({ "command": "generate", "seeds": 3 }));
    let updates: Vec<Vec<u8>> = list(&histories)
        .iter()
        .flat_map(|h| list(&h["updates"]).iter().map(|u| bytes(&u["update"])))
        .collect();
    let mut state = 7_u32;
    let mut below = move |n: usize| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state as usize % n
    };
    std::panic::set_hook(Box::new(|_| {}));
    let (mut panics, mut errors, mut accepted) = (0, 0, 0);
    // Another document of the same process, to see that a panic stays in its own.
    let neighbour = Copy::new(16);
    for update in &updates {
        neighbour.apply(update);
    }
    let before = neighbour.projection();
    for i in 0..20_000 {
        let mut damaged = updates[i % updates.len()].clone();
        for _ in 0..=below(3) {
            let at = below(damaged.len());
            damaged[at] ^= u8::try_from(1 + below(255)).expect("a byte");
        }
        if i % 7 == 0 {
            damaged.truncate(below(damaged.len()));
        }
        match catch_unwind(|| {
            let copy = Copy::new(12);
            let applied = collab_yrs::decode(&damaged)
                .is_ok_and(|u| copy.doc.transact_mut().apply_update(u).is_ok());
            // What the server does next with an accepted update.
            if applied {
                assert_ne!(copy.state(), [] as [u8; 0]);
            }
            applied
        }) {
            Ok(true) => accepted += 1,
            Ok(false) => errors += 1,
            Err(_) => panics += 1,
        }
        if (i + 1) % 100 == 0 || i < 100 && (i + 1) % 10 == 0 {
            println!(
                "damaged updates after {}: {panics} panics, {errors} errors, {accepted} accepted",
                i + 1
            );
        }
    }
    // Without the guard 52 of these panic in debug.
    assert_eq!(panics, 0);
    assert_eq!(neighbour.projection(), before);
    neighbour
        .body
        .insert(&mut neighbour.doc.transact_mut(), 0, "still alive");
    assert_ne!(neighbour.state(), [] as [u8; 0]);
}

fn resident() -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").expect("linux");
    let line = status
        .lines()
        .find(|l| l.starts_with("VmRSS:"))
        .expect("VmRSS");
    line.split_whitespace()
        .nth(1)
        .and_then(|kb| kb.parse::<u64>().ok())
        .expect("kB")
        * 1024
}

/// The rendered limit of `/collab` (512 KiB), pasted and then typed over.
#[test]
#[ignore = "measures the process; run alone"]
fn memory_of_large_documents() {
    for keystrokes in [0, 200_000, 1_000_000] {
        let made = node(&json!({ "command": "large", "size": 500_000, "keystrokes": keystrokes }));
        let state = bytes(&made["state"]);
        let before = resident();
        let started = Instant::now();
        let copies: Vec<Copy> = (0..10)
            .map(|i| {
                let copy = Copy::new(20 + i);
                copy.apply(&state);
                copy
            })
            .collect();
        let load = started.elapsed() / 10;
        let memory = (resident().saturating_sub(before)) / 10;
        assert_eq!(copies[0].projection(), made["projection"]);
        let started = Instant::now();
        assert_eq!(copies[0].state().len(), state.len());
        let encode = started.elapsed();
        let started = Instant::now();
        let units = copies[0].units().len();
        let walk = started.elapsed();
        let yjs = node(&json!({ "command": "load", "state": made["state"] }));
        println!(
            "{keystrokes} keystrokes: state {} KiB, {units} units | Rust load {load:?}, encode {encode:?}, blame walk {walk:?}, {} KiB per document | Yjs load {:.0} ms, encode {:.0} ms, blame {:.0} ms, {:.0} KiB per document",
            state.len() / 1024,
            memory / 1024,
            yjs["loadMs"].as_f64().expect("ms"),
            yjs["encodeMs"].as_f64().expect("ms"),
            made["blameMs"].as_f64().expect("ms"),
            yjs["bytesPerDocument"].as_f64().expect("bytes") / 1024.0,
        );
        drop(copies);
    }
}
