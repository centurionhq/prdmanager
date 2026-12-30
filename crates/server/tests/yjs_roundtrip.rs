//! SDD-175, before phase 2: a collaborative document as `packages/server` stores it (Yjs updates, v1
//! encoding) opens in Rust with `yrs`, is edited and goes back to Yjs without loss. The Node half is
//! `support/yjs_peer.mjs`; it needs `node` and the repository's `node_modules` (`npm ci`).

use std::io::Write;
use std::process::{Command, Stdio};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use yrs::updates::{decoder::Decode, encoder::Encode};
use yrs::{
    Any, ClientID, Doc, GetString, Map, MapRef, OffsetKind, Options, Out, ReadTxn, StateVector,
    Text, TextRef, Transact, Update,
};

const RUST_CLIENT: u32 = 4001;

fn node(request: &Value) -> Value {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let mut child = Command::new("node")
        .args(["--import", "tsx", "--conditions=@prdm/source"])
        .arg("crates/server/tests/support/yjs_peer.mjs")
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

/// The document the way the Node server creates it. Both options are required: `yrs` counts text offsets
/// in bytes and collects deleted content unless told otherwise, and Yjs here does neither.
struct Collab {
    doc: Doc,
    fm: MapRef,
    body: TextRef,
}

impl Collab {
    fn new() -> Self {
        let mut options = Options::with_client_id(ClientID::new(RUST_CLIENT.into()));
        options.offset_kind = OffsetKind::Utf16;
        options.skip_gc = true;
        let doc = Doc::with_options(options);
        let fm = doc.get_or_insert_map("fm");
        let body = doc.get_or_insert_text("body");
        Self { doc, fm, body }
    }

    fn apply(&self, update: &Value) {
        let bytes = STANDARD
            .decode(update.as_str().expect("base64 text"))
            .expect("base64");
        let update = Update::decode_v1(&bytes).expect("a v1 update");
        self.doc
            .transact_mut()
            .apply_update(update)
            .expect("the update applies");
    }

    /// The same shape as `projectDoc` of `@prdm/collab`.
    fn projection(&self) -> Value {
        let txn = self.doc.transact();
        let fields: serde_json::Map<String, Value> = self
            .fm
            .iter(&txn)
            .map(|(key, value)| match value {
                Out::Any(any) => (key.to_owned(), to_json(&any)),
                _ => panic!("nested type under {key}"),
            })
            .collect();
        let title = fields.get("title").cloned().unwrap_or_else(|| json!(""));
        json!({ "title": title, "fields": fields, "body": self.body.get_string(&txn) })
    }

    /// The UTF-16 offset of `needle`, as JavaScript's `indexOf` gives it.
    fn offset_of(&self, needle: &str) -> u32 {
        let body = self.body.get_string(&self.doc.transact());
        let byte = body.find(needle).expect("the text is there");
        utf16_len(&body[..byte])
    }
}

fn utf16_len(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).expect("a short text")
}

/// Numbers print as JavaScript's `JSON.stringify` does: without a fraction when they are whole.
fn to_json(any: &Any) -> Value {
    match any {
        Any::Bool(value) => json!(value),
        Any::String(value) => json!(value.as_ref()),
        #[allow(clippy::cast_possible_truncation)]
        Any::Number(value) if value.fract() == 0.0 => json!(*value as i64),
        Any::Number(value) => json!(value),
        Any::Array(items) => items.iter().map(to_json).collect(),
        other => panic!("not a frontmatter value: {other:?}"),
    }
}

#[test]
fn a_stored_document_round_trips_through_rust() {
    let seeded = node(&json!({ "command": "seed" }));
    let rust = Collab::new();

    // Open it as the server does: `working_state`, then the `doc_updates` rows in order.
    rust.apply(&seeded["workingState"]);
    for row in seeded["tail"].as_array().expect("rows") {
        rust.apply(row);
    }
    assert_eq!(rust.projection(), seeded["projection"], "opened in Rust");

    // Edit it: insert after characters outside the BMP, delete text, set and delete fields.
    let before = rust.doc.transact().state_vector();
    let after_emoji = rust.offset_of("👩‍💻") + utf16_len("👩‍💻");
    let task = rust.offset_of("Primera");
    {
        let mut txn = rust.doc.transact_mut();
        rust.body.remove_range(&mut txn, task, utf16_len("Primera"));
        rust.body.insert(&mut txn, task, "Revisada en Rust 🦀");
        rust.body
            .insert(&mut txn, after_emoji, " (añadido tras el emoji)");
        rust.fm.insert(&mut txn, "status", "approved");
        rust.fm.insert(&mut txn, "approved", true);
        rust.fm.insert(
            &mut txn,
            "architects",
            Any::from(vec![Any::from("PRD-001")]),
        );
        rust.fm.insert(&mut txn, "timestamp", 1_798_700_000_000_f64);
        rust.fm.remove(&mut txn, "doomed");
    }
    let projection = rust.projection();
    assert!(projection["body"]
        .as_str()
        .expect("text")
        .contains("👩‍💻 (añadido tras el emoji)"));

    let (diff, full, state_vector) = {
        let txn = rust.doc.transact();
        (
            txn.encode_state_as_update_v1(&before),
            txn.encode_state_as_update_v1(&StateVector::default()),
            txn.state_vector().encode_v1(),
        )
    };

    // Back in Node: the assertions of `check` are in the peer.
    let reply = node(&json!({
        "command": "check",
        "rustClient": RUST_CLIENT,
        "diff": STANDARD.encode(diff),
        "full": STANDARD.encode(full),
        "stateVector": STANDARD.encode(state_vector),
        "projection": projection,
    }));

    // And what Node typed meanwhile merges in Rust to the same document.
    rust.apply(&reply["concurrent"]);
    assert_eq!(
        rust.projection(),
        reply["merged"],
        "concurrent edits converge"
    );
}
