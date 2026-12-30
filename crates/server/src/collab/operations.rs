//! What the HTTP routes ask of a live document beyond reading and writing it (`collab/blame.ts`,
//! `comment-anchor.ts`, `versions.ts`, `restore.ts`, `accept-agent-proposal.ts`). It runs here, in the
//! actor of the document: the gateway does not run `yrs`.
//!
//! Nothing here touches the live copy. What has to change is computed over a scratch copy and comes
//! back as an update, which the actor stores and sends like any other write.

use std::collections::{BTreeMap, HashMap};

use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use yrs::{
    types::text::{ChangeKind, YChange},
    updates::{decoder::Decode, encoder::Encode},
    Any, Assoc, GetString, IdSet, IndexedSequence, Map as _, MapRef, Out, ReadTxn, Snapshot,
    StateVector, StickyIndex, Text, TextRef, Transact, Update,
};

use super::{
    draft_edit::{TextEdit, Undone},
    ydoc,
};
use crate::rules::validate_forbidden::injection_issues;

/// The actor of what an accepted proposal writes.
pub const AGENT_ACTOR_ID: &str = "agent:deepseek";

/// One request about a document.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum Operation {
    /// Who last touched each line and field.
    Blame,
    /// The text each comment anchor covers now.
    Quotes { anchors: Vec<Anchor> },
    /// A new anchor over `[start_index, end_index)` of the body.
    Anchor { start_index: u32, end_index: u32 },
    /// What a version is saved from. `order` is the order of the fields of the latest version.
    Capture { order: Vec<String> },
    /// Writes back what the document held at a snapshot, for a user.
    Restore { snapshot: String, user_id: String },
    /// An agent proposal: whether it still applies, and if `apply`, applies it.
    Proposal {
        proposal: Proposal,
        on_behalf_of: String,
        apply: bool,
    },
    /// What `edit_draft` of Construir writes, for a person.
    Draft {
        edits: Vec<TextEdit>,
        set: Map<String, Value>,
        unset: Vec<String>,
        kind: String,
        on_behalf_of: String,
    },
    /// Undoes the rows of one `edit_draft` call, as the person's own edit.
    Revert { edits: Vec<Undone>, user_id: String },
    /// Adds to `justified_by`, as the person's own edit.
    Justify { ids: Vec<String>, user_id: String },
}

/// Base64 of two encoded relative positions.
#[derive(Debug, Clone, Deserialize)]
pub struct Anchor {
    pub start: String,
    pub end: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edit {
    pub anchor_start: String,
    pub anchor_end: String,
    pub expected_text: String,
    pub replacement: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub edits: Vec<Edit>,
    pub fields_set: Option<Map<String, Value>>,
    pub fields_unset: Option<Vec<String>>,
}

/// Why an operation has no answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// What was asked cannot be done with this document.
    Invalid,
    /// The database or the document failed: see the log.
    Failed,
}

/// The two roots of a document.
#[derive(Clone, Copy)]
pub(super) struct Roots<'a> {
    pub doc: &'a yrs::Doc,
    pub fm: &'a MapRef,
    pub body: &'a TextRef,
}

/// A copy that can be changed without anyone seeing it.
pub(super) struct Scratch {
    doc: yrs::Doc,
    fm: MapRef,
    body: TextRef,
}

impl Scratch {
    pub(super) fn roots(&self) -> Roots<'_> {
        Roots {
            doc: &self.doc,
            fm: &self.fm,
            body: &self.body,
        }
    }

    fn of(state: &[u8]) -> Result<Self, Failure> {
        let mut client = [0; 4];
        // Without randomness the id is 0, which is as good as any other.
        let _ = getrandom::fill(&mut client);
        let (doc, fm, body) = ydoc::document(u32::from_le_bytes(client));
        let update = Update::decode_v1(state).map_err(|_| Failure::Failed)?;
        doc.transact_mut()
            .apply_update(update)
            .map_err(|_| Failure::Failed)?;
        Ok(Self { doc, fm, body })
    }

    pub(super) fn copy(of: Roots<'_>) -> Result<Self, Failure> {
        let state = of
            .doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        Self::of(&state)
    }
}

/// A row of `doc_updates`, as blame reads it.
#[derive(Debug)]
pub struct Recorded {
    /// `(client, from, to)`.
    pub structs: Vec<(u64, u32, u32)>,
    /// `(client, clock, len)`.
    pub deletes: Vec<(u64, u32, u32)>,
    pub actor_kind: Option<String>,
    pub user_id: Option<String>,
    pub on_behalf_of: Option<String>,
    pub agent_id: Option<String>,
    pub received_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Attribution {
    actor_kind: String,
    user_id: Option<String>,
    on_behalf_of: Option<String>,
    agent_id: Option<String>,
    received_at: String,
}

/// `(from, to, row)` per client.
type Intervals = HashMap<u64, Vec<(u32, u32, usize)>>;

struct Index {
    rows: Vec<Attribution>,
    inserts: Intervals,
    deletes: Intervals,
}

impl Index {
    fn new(recorded: &[Recorded]) -> Self {
        let mut index = Self {
            rows: Vec::with_capacity(recorded.len()),
            inserts: HashMap::new(),
            deletes: HashMap::new(),
        };
        for (row, recorded) in recorded.iter().enumerate() {
            index.rows.push(Attribution {
                actor_kind: recorded.actor_kind.clone().unwrap_or("system".into()),
                user_id: recorded.user_id.clone(),
                on_behalf_of: recorded.on_behalf_of.clone(),
                agent_id: recorded.agent_id.clone(),
                received_at: recorded
                    .received_at
                    .to_rfc3339_opts(SecondsFormat::Millis, true),
            });
            for &(client, from, to) in &recorded.structs {
                index
                    .inserts
                    .entry(client)
                    .or_default()
                    .push((from, to, row));
            }
            for &(client, clock, len) in &recorded.deletes {
                let to = clock.saturating_add(len);
                index
                    .deletes
                    .entry(client)
                    .or_default()
                    .push((clock, to, row));
            }
        }
        index
    }

    /// The most recent row that covers the clock; the first of those received together.
    fn find(&self, intervals: &Intervals, client: u64, clock: u32) -> Option<&Attribution> {
        let mut best: Option<&Attribution> = None;
        for &(from, to, row) in intervals.get(&client)? {
            let found = &self.rows[row];
            if (from..to).contains(&clock) && newer(found, best) {
                best = Some(found);
            }
        }
        best
    }
}

fn newer(candidate: &Attribution, current: Option<&Attribution>) -> bool {
    current.is_none_or(|current| candidate.received_at > current.received_at)
}

/// One UTF-16 unit of the body, deleted ones included, in list order.
struct Unit {
    client: u64,
    clock: u32,
    deleted: bool,
    code: u16,
}

/// `yrs` keeps the item list private; this goes through the two-snapshot text diff.
fn units(scratch: &Scratch) -> Result<Vec<Unit>, Failure> {
    let mut txn = scratch.doc.transact_mut();
    let now = txn.snapshot();
    let nothing_deleted = Snapshot::new(now.state_map.clone(), IdSet::default());
    let all = scratch.body.diff_range(
        &mut txn,
        Some(&now),
        Some(&nothing_deleted),
        YChange::identity,
    );
    let live = scratch.body.diff_range(
        &mut txn,
        Some(&now),
        Some(&Snapshot::default()),
        YChange::identity,
    );
    let chunk_units = |insert: &Out, change: &YChange, deleted: bool| {
        let Out::Any(Any::String(text)) = insert else {
            return Vec::new();
        };
        let (client, clock) = (change.id.client.get(), change.id.clock);
        text.encode_utf16()
            .zip(clock..)
            .map(|(code, clock)| Unit {
                client,
                clock,
                deleted,
                code,
            })
            .collect()
    };
    let mut alive = live.iter().flat_map(|chunk| match &chunk.ychange {
        Some(change) => chunk_units(&chunk.insert, change, false),
        None => Vec::new(),
    });
    let mut out = Vec::new();
    for chunk in &all {
        match &chunk.ychange {
            Some(change) if change.kind == ChangeKind::Removed => {
                out.extend(chunk_units(&chunk.insert, change, true));
            }
            _ => {
                let Out::Any(Any::String(text)) = &chunk.insert else {
                    continue;
                };
                for _ in text.encode_utf16() {
                    out.push(alive.next().ok_or(Failure::Failed)?);
                }
            }
        }
    }
    Ok(out)
}

/// The `(client, clock)` of the item behind each field: what removing it from a copy deletes.
fn field_items(of: Roots<'_>) -> Result<BTreeMap<String, (u64, u32)>, Failure> {
    let scratch = Scratch::copy(of)?;
    let keys: Vec<String> = {
        let txn = scratch.doc.transact();
        scratch.fm.keys(&txn).map(str::to_owned).collect()
    };
    let mut items = BTreeMap::new();
    for key in keys {
        let mut txn = scratch.doc.transact_mut();
        scratch.fm.remove(&mut txn, &key);
        let update = Update::decode_v1(&txn.encode_update_v1()).map_err(|_| Failure::Failed)?;
        if let Some(&(client, clock, _)) = ydoc::update_ranges(&update).1.first() {
            items.insert(key, (client, clock));
        }
    }
    Ok(items)
}

/// Keeps the latest of what touched a line.
fn touch<'a>(lines: &mut [Option<&'a Attribution>], line: usize, by: Option<&'a Attribution>) {
    let (Some(slot), Some(by)) = (lines.get_mut(line), by) else {
        return;
    };
    if newer(by, *slot) {
        *slot = Some(by);
    }
}

/// `computeBlame` of `@prdm/collab`.
pub(super) fn blame(of: Roots<'_>, recorded: &[Recorded]) -> Result<Value, Failure> {
    let index = Index::new(recorded);
    let text = of.body.get_string(&of.doc.transact());
    let count = text.split('\n').count();
    // A real touch of a line wins over the empty edge of an item of several lines.
    let mut strong: Vec<Option<&Attribution>> = vec![None; count];
    let mut weak = strong.clone();
    let units = units(&Scratch::copy(of)?)?;
    // What Yjs holds as one item: consecutive clocks of a client, all alive or all deleted.
    let items = units.chunk_by(|a, b| {
        a.client == b.client && a.deleted == b.deleted && a.clock.checked_add(1) == Some(b.clock)
    });
    let mut line = 0;
    for item in items {
        let first = &item[0];
        if first.deleted {
            let by = index.find(&index.deletes, first.client, first.clock);
            touch(&mut strong, line, by);
            continue;
        }
        let by = index.find(&index.inserts, first.client, first.clock);
        let parts: Vec<_> = item.split(|unit| unit.code == u16::from(b'\n')).collect();
        for (at, part) in parts.iter().enumerate() {
            let lines = if part.is_empty() && parts.len() > 1 {
                &mut weak
            } else {
                &mut strong
            };
            touch(lines, line, by);
            if at + 1 < parts.len() {
                line += 1;
            }
        }
    }
    let lines: Vec<Value> = strong
        .iter()
        .zip(&weak)
        .enumerate()
        .map(|(line, (strong, weak))| json!({"line": line, "attribution": strong.or(*weak)}))
        .collect();
    let fields: Map<String, Value> = field_items(of)?
        .into_iter()
        .map(|(key, (client, clock))| {
            let by = index.find(&index.inserts, client, clock);
            let field = json!({"key": key, "attribution": by});
            (key, field)
        })
        .collect();
    Ok(json!({"lines": lines, "fields": fields}))
}

/// Where a stored relative position is now.
fn position<T: ReadTxn>(txn: &T, encoded: &str) -> Option<u32> {
    let bytes = STANDARD.decode(encoded).ok()?;
    let index = StickyIndex::decode_v1(&bytes).ok()?;
    Some(index.get_offset(txn)?.index)
}

/// `[from, to)` of an anchor; `None` once what it covered is gone.
fn range<T: ReadTxn>(txn: &T, start: &str, end: &str) -> Option<(u32, u32)> {
    let (from, to) = (position(txn, start)?, position(txn, end)?);
    (to > from).then_some((from, to))
}

/// The body in the UTF-16 units the positions count.
fn utf16<T: ReadTxn>(of: Roots<'_>, txn: &T) -> Vec<u16> {
    of.body.get_string(txn).encode_utf16().collect()
}

fn quote<T: ReadTxn>(body: &[u16], txn: &T, start: &str, end: &str) -> Option<String> {
    let (from, to) = range(txn, start, end)?;
    let covered = body.get(from as usize..to as usize)?;
    Some(String::from_utf16_lossy(covered))
}

pub(super) fn quotes(of: Roots<'_>, anchors: &[Anchor]) -> Value {
    let txn = of.doc.transact();
    // Once for them all: a document may hold many threads.
    let body = utf16(of, &txn);
    let quoted: Vec<_> = anchors
        .iter()
        .map(|anchor| quote(&body, &txn, &anchor.start, &anchor.end))
        .collect();
    json!({ "quoted": quoted })
}

pub(super) fn anchor(of: Roots<'_>, start: u32, end: u32) -> Value {
    let txn = of.doc.transact();
    if start > end || end > of.body.len(&txn) {
        return json!({"beyondEnd": true});
    }
    let at = |index| {
        let position: Option<StickyIndex> = of.body.sticky_index(&txn, index, Assoc::After);
        position.map(|position| STANDARD.encode(position.encode_v1()))
    };
    let (Some(start), Some(end)) = (at(start), at(end)) else {
        return json!({"beyondEnd": true});
    };
    let quoted = quote(&utf16(of, &txn), &txn, &start, &end);
    json!({"start": start, "end": end, "quotedText": quoted})
}

/// A value of the frontmatter as JSON, with whole numbers written as JavaScript writes them.
pub(super) fn json_value(value: &Any) -> Option<Value> {
    match value {
        Any::String(text) => Some(Value::from(text.as_ref())),
        Any::Bool(flag) => Some(Value::Bool(*flag)),
        Any::Number(yrs::Number::Int(number)) => Some(Value::from(*number)),
        #[allow(clippy::cast_possible_truncation)]
        Any::Number(yrs::Number::Float(number)) if number.fract() == 0.0 && number.abs() < 9e15 => {
            Some(Value::from(*number as i64))
        }
        Any::Number(yrs::Number::Float(number)) => {
            serde_json::Number::from_f64(*number).map(Value::Number)
        }
        Any::Array(items) => items.iter().map(json_value).collect(),
        _ => None,
    }
}

/// `assertValidRoot`: a string, a number, a boolean or a list of strings.
pub(super) fn frontmatter_value(value: &Value) -> Option<Any> {
    match value {
        Value::String(text) => Some(Any::from(text.as_str())),
        Value::Bool(flag) => Some(Any::Bool(*flag)),
        Value::Number(number) => match number.as_i64() {
            Some(whole) => Some(Any::Number(yrs::Number::Int(whole))),
            None => number.as_f64().map(|n| Any::Number(yrs::Number::Float(n))),
        },
        Value::Array(items) => items
            .iter()
            .map(|item| item.as_str().map(Any::from))
            .collect::<Option<Vec<_>>>()
            .map(|items| Any::Array(items.into())),
        Value::Null | Value::Object(_) => None,
    }
}

pub(super) fn fields<T: ReadTxn>(of: Roots<'_>, txn: &T) -> HashMap<String, Value> {
    of.fm
        .iter(txn)
        .filter_map(|(key, value)| match value {
            Out::Any(value) => Some((key.to_owned(), json_value(&value)?)),
            _ => None,
        })
        .collect()
}

/// The fields in a stable order: `order` first, then as they were written. A `yrs` map has no order of
/// its own, and Node keeps the one of insertion.
fn ordered_fields(of: Roots<'_>, order: &[String]) -> Result<Map<String, Value>, Failure> {
    let items = field_items(of)?;
    let mut held = fields(of, &of.doc.transact());
    let mut new: Vec<String> = held
        .keys()
        .filter(|key| !order.contains(key))
        .cloned()
        .collect();
    new.sort_by_key(|key| items.get(key).copied());
    Ok(order
        .iter()
        .chain(&new)
        .filter_map(|key| held.remove_entry(key))
        .collect())
}

pub(super) fn capture(of: Roots<'_>, order: &[String]) -> Result<Value, Failure> {
    let fields = ordered_fields(of, order)?;
    let txn = of.doc.transact();
    Ok(json!({
        "fields": fields,
        "body": of.body.get_string(&txn),
        "snapshot": STANDARD.encode(txn.snapshot().encode_v1()),
    }))
}

/// The update that writes back what `of` held at `snapshot` (`applyProjection` of `@prdm/collab`).
pub(super) fn restore(of: Roots<'_>, snapshot: &str) -> Result<Vec<u8>, Failure> {
    let bytes = STANDARD.decode(snapshot).map_err(|_| Failure::Invalid)?;
    let snapshot = Snapshot::decode_v1(&bytes).map_err(|_| Failure::Invalid)?;
    let mut writer = yrs::updates::encoder::EncoderV1::new();
    of.doc
        .transact()
        .encode_state_from_snapshot(&snapshot, &mut writer)
        .map_err(|_| Failure::Failed)?;
    let past = Scratch::of(&yrs::updates::encoder::Encoder::to_vec(writer))?;
    let restored = ordered_fields(past.roots(), &[])?;
    let text = past.body.get_string(&past.doc.transact());
    let title = restored
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();

    let scratch = Scratch::copy(of)?;
    let mut txn = scratch.doc.transact_mut();
    let keys: Vec<String> = scratch.fm.keys(&txn).map(str::to_owned).collect();
    for key in keys {
        scratch.fm.remove(&mut txn, &key);
    }
    let mut restored = restored;
    restored.insert("title".into(), title.into());
    for (key, value) in &restored {
        if let Some(value) = frontmatter_value(value) {
            scratch.fm.insert(&mut txn, key.as_str(), value);
        }
    }
    let length = scratch.body.len(&txn);
    scratch.body.remove_range(&mut txn, 0, length);
    scratch.body.insert(&mut txn, 0, &text);
    Ok(txn.encode_update_v1())
}

/// The update that applies a proposal; `None` once it is stale (`findStaleReason`).
pub(super) fn proposal(of: Roots<'_>, proposal: &Proposal) -> Result<Option<Vec<u8>>, Failure> {
    let ranges = {
        let txn = of.doc.transact();
        let body = utf16(of, &txn);
        let mut ranges = Vec::new();
        for edit in &proposal.edits {
            let (start, end) = (&edit.anchor_start, &edit.anchor_end);
            if quote(&body, &txn, start, end).as_deref() != Some(edit.expected_text.as_str()) {
                return Ok(None);
            }
            let Some(range) = range(&txn, start, end) else {
                return Ok(None);
            };
            ranges.push((range, edit.replacement.as_str()));
        }
        if proposal.fields_set.is_some() || proposal.fields_unset.is_some() {
            let current: Map<String, Value> = fields(of, &txn).into_iter().collect();
            let mut rendered = current.clone();
            rendered.extend(proposal.fields_set.clone().unwrap_or_default());
            for key in proposal.fields_unset.iter().flatten() {
                rendered.remove(key);
            }
            if !injection_issues(&rendered, Some(&current)).is_empty() {
                return Ok(None);
            }
        }
        ranges
    };
    // Back to front, so that no edit moves one still to be made.
    let mut ranges = ranges;
    ranges.sort_by_key(|((from, _), _)| std::cmp::Reverse(*from));
    let scratch = Scratch::copy(of)?;
    let mut txn = scratch.doc.transact_mut();
    for ((from, to), replacement) in ranges {
        scratch.body.remove_range(&mut txn, from, to - from);
        scratch.body.insert(&mut txn, from, replacement);
    }
    for (key, value) in proposal.fields_set.iter().flatten() {
        if let Some(value) = frontmatter_value(value) {
            scratch.fm.insert(&mut txn, key.as_str(), value);
        }
    }
    for key in proposal.fields_unset.iter().flatten() {
        scratch.fm.remove(&mut txn, key);
    }
    Ok(Some(txn.encode_update_v1()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_anchor_inside_a_surrogate_pair_does_not_panic() {
        let (doc, fm, body) = ydoc::document(1);
        body.insert(&mut doc.transact_mut(), 0, "a😀b");
        let of = Roots {
            doc: &doc,
            fm: &fm,
            body: &body,
        };
        for (start, end) in [(0, 2), (2, 4), (2, 3), (1, 2)] {
            let made = anchor(of, start, end);
            assert!(made["start"].is_string(), "{start}..{end}: {made}");
        }
        assert_eq!(body.get_string(&doc.transact()), "a😀b");
    }
}
