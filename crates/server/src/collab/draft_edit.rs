//! What Construir writes into a draft, computed over a scratch copy of the live document
//! (`construir/draft-edit.ts`, `undo-agent-edit.ts` and the change of `construir-justification.ts`).
//! Everything is checked against the very copy the change is then made on, and it is all or nothing.

use std::sync::LazyLock;

use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use yrs::{
    updates::{decoder::Decode, encoder::Encode},
    Assoc, GetString, IndexedSequence, Map as _, ReadTxn, StickyIndex, Text, Transact,
};

use super::operations::{fields, frontmatter_value, Failure, Roots, Scratch};
use crate::{agent::sections, rules::validate_forbidden::injection_issues};

const SECTION_MAX_CHARS: usize = 4_000;
/// How much of each side a deletion keeps, so its undo can tell the place is still the same.
const DELETION_CONTEXT_UNITS: usize = 32;

/// Either quotes text, or names a whole section by its heading line.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextEdit {
    pub expected_text: Option<String>,
    pub section: Option<String>,
    pub occurrence: Option<usize>,
    pub replacement: String,
}

/// An edit of the agent as it was recorded, to be undone.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Undone {
    pub anchor_start: Option<String>,
    pub anchor_end: Option<String>,
    pub text_before: Option<String>,
    pub text_after: Option<String>,
    pub fields: Option<Map<String, Value>>,
}

/// Why nothing is written, as the model is told.
struct Refusal(&'static str, String);

struct Located<'a> {
    from: usize,
    to: usize,
    replacement: &'a str,
}

/// A byte range of the body.
struct Section<'a> {
    heading: &'a str,
    level: usize,
    from: usize,
    to: usize,
}

fn cut(text: &str, units: usize) -> &str {
    let mut taken = 0;
    let end = text.char_indices().find(|(_, c)| {
        taken += c.len_utf16();
        taken > units
    });
    end.map_or(text, |(at, _)| &text[..at])
}

fn body_sections(body: &str) -> Vec<Section<'_>> {
    let lines: Vec<&str> = body.split('\n').collect();
    let mut offsets = vec![0];
    for line in &lines {
        offsets.push(offsets.last().copied().unwrap_or(0) + line.len() + 1);
    }
    let headings: Vec<(&str, usize, usize)> = sections(&lines)
        .iter()
        .filter(|section| section.heading.starts_with('#'))
        .map(|section| {
            let line = lines[section.from - 1].trim();
            let level = section.heading.find(' ').unwrap_or(0);
            (line, level, offsets[section.from - 1])
        })
        .collect();
    headings
        .iter()
        .enumerate()
        .map(|(index, &(heading, level, from))| {
            let next = headings[index + 1..].iter().find(|next| next.1 <= level);
            Section {
                heading,
                level,
                from,
                to: next.map_or(body.len(), |next| next.2),
            }
        })
        .collect()
}

fn quoted_json(text: &str) -> String {
    Value::from(text).to_string()
}

/// What the model needs to retry: the section its quote most likely belongs to, as it reads now.
fn current_section(body: &str, quoted: &str) -> String {
    let lines: Vec<&str> = body.split('\n').collect();
    let index = sections(&lines);
    let text_of = |at: usize| lines[index[at].from - 1..index[at].to].join("\n");
    let mut candidates: Vec<&str> = quoted
        .split('\n')
        .map(str::trim)
        .filter(|line| line.encode_utf16().count() > 3)
        .collect();
    candidates.sort_by_key(|line| std::cmp::Reverse(line.encode_utf16().count()));
    let found = candidates
        .iter()
        .find_map(|line| (0..index.len()).find(|&at| text_of(at).contains(line)));
    match found {
        Some(at) => format!(
            "The section reads now:\n{}",
            cut(&text_of(at), SECTION_MAX_CHARS)
        ),
        None => format!(
            "The body’s sections are: {}. Read the one you need with read_document.",
            index
                .iter()
                .map(|section| section.heading.as_str())
                .collect::<Vec<_>>()
                .join(" | ")
        ),
    }
}

fn section_range(body: &str, edit: &TextEdit, wanted: &str) -> Result<(usize, usize), Refusal> {
    let all = body_sections(body);
    let named: Vec<&Section> = all.iter().filter(|s| s.heading == wanted.trim()).collect();
    let Some(found) = named.get(edit.occurrence.unwrap_or(0)) else {
        let headings: Vec<&str> = all.iter().map(|s| s.heading).collect();
        return Err(Refusal(
            "no_such_section",
            format!(
                "there is no section {}; nothing was written. The body’s sections are: {}",
                quoted_json(wanted),
                headings.join(" | ")
            ),
        ));
    };
    if edit.occurrence.is_none() && named.len() > 1 {
        return Err(Refusal(
            "ambiguous_section",
            format!(
                "{} appears more than once; say which occurrence",
                quoted_json(wanted)
            ),
        ));
    }
    // What separates it from the next section stays, unless the section goes.
    let to = if edit.replacement.is_empty() {
        found.to
    } else {
        found.from + body[found.from..found.to].trim_end().len()
    };
    Ok((found.from, to))
}

/// Replacing a heading with itself plus content, over a section that has some, leaves two versions of
/// it: what a model does when it takes the document to be still empty.
fn no_second_version(
    body: &str,
    from: usize,
    quoted: &str,
    replacement: &str,
) -> Result<(), Refusal> {
    /// What a template leaves under a heading: comments and empty list items or checkboxes.
    static PLACEHOLDERS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"<!--[\s\S]*?-->|(?m:^[ \t]*(?:[-*+]|[0-9]+\.)(?:[ \t]+\[[ xX]?\])?[ \t]*$)")
            .expect("a constant pattern")
    });
    let heading = quoted.trim();
    let written = replacement.trim();
    if !written.starts_with(&format!("{heading}\n")) || written.ends_with(heading) {
        return Ok(());
    }
    let all = body_sections(body);
    let Some(section) = all
        .iter()
        .find(|s| s.heading == heading && s.from <= from && from < s.from + heading.len() + 1)
    else {
        return Ok(());
    };
    debug_assert!(section.level > 0);
    let text = body[section.from..section.to].trim_end();
    let under = text.get(heading.len()..).unwrap_or_default();
    if PLACEHOLDERS.replace_all(under, "").trim().is_empty() {
        return Ok(());
    }
    let named = quoted_json(heading);
    Err(Refusal(
        "section_has_content",
        format!(
            "{named} already has content and this would add a second version of it; nothing was written. To rewrite it use {{\"section\": {named}, \"replacement\": \"the whole new section\"}}. It reads now:\n{}",
            cut(text, SECTION_MAX_CHARS)
        ),
    ))
}

/// Where `needle` starts the `occurrence`-th time, overlaps included.
fn find(haystack: &str, needle: &str, occurrence: usize) -> Option<usize> {
    let mut from = 0;
    let mut at = 0;
    for _ in 0..=occurrence {
        at = from + haystack.get(from..)?.find(needle)?;
        from = at + haystack[at..].chars().next().map_or(1, char::len_utf8);
    }
    Some(at)
}

fn quoted_range(body: &str, edit: &TextEdit) -> Result<(usize, usize), Refusal> {
    let quoted = edit.expected_text.as_deref().unwrap_or_default();
    if quoted.trim().is_empty() {
        return Err(Refusal(
            "blank_expected_text",
            "expectedText must quote visible text of the body".into(),
        ));
    }
    let occurrence = edit.occurrence.unwrap_or(0);
    let Some(from) = find(body, quoted, occurrence) else {
        return Err(Refusal(
            "text_changed",
            format!(
                "expectedText {} (occurrence {occurrence}) is not in the body; nothing was written. {}",
                quoted_json(quoted),
                current_section(body, quoted)
            ),
        ));
    };
    if edit.occurrence.is_none() && find(body, quoted, 1).is_some() {
        return Err(Refusal(
            "ambiguous_text",
            format!(
                "expectedText {} appears more than once; quote more of it or say which occurrence",
                quoted_json(quoted)
            ),
        ));
    }
    no_second_version(body, from, quoted, &edit.replacement)?;
    Ok((from, from + quoted.len()))
}

fn locate<'a>(body: &str, edits: &'a [TextEdit]) -> Result<Vec<Located<'a>>, Refusal> {
    let mut located: Vec<Located> = Vec::new();
    for edit in edits {
        let (from, to) = match &edit.section {
            Some(section) => section_range(body, edit, section)?,
            None => quoted_range(body, edit)?,
        };
        if located
            .iter()
            .any(|other| other.from < to && from < other.to)
        {
            return Err(Refusal(
                "overlapping_edits",
                "two edits target overlapping text".into(),
            ));
        }
        located.push(Located {
            from,
            to,
            replacement: &edit.replacement,
        });
    }
    located.sort_by_key(|edit| edit.from);
    Ok(located)
}

/// The only fields the agent writes, per kind, all of them lists.
fn agent_fields(kind: &str) -> &'static [&'static str] {
    match kind {
        "BC" => &["tags"],
        "PRD" => &["tags", "evolves_from"],
        _ => &[],
    }
}

/// What the change of fields is recorded as; `None` when it asks for none.
fn check_fields(
    current: &Map<String, Value>,
    set: &Map<String, Value>,
    unset: &[String],
    kind: &str,
) -> Result<Option<Map<String, Value>>, Refusal> {
    let keys: Vec<&String> = set.keys().chain(unset).collect();
    if keys.is_empty() {
        return Ok(None);
    }
    let allowed = agent_fields(kind);
    let refused: Vec<&str> = keys
        .iter()
        .map(|key| key.as_str())
        .filter(|key| !allowed.contains(key))
        .collect();
    if !refused.is_empty() {
        let may = if allowed.is_empty() {
            "nothing".to_owned()
        } else {
            allowed.join(", ")
        };
        return Err(Refusal(
            "forbidden_fields",
            format!(
                "{} cannot be changed by the agent; in a {kind} it may only change: {may}",
                refused.join(", ")
            ),
        ));
    }
    if let Some((key, _)) = set.iter().find(|(_, value)| !value.is_array()) {
        return Err(Refusal(
            "field_type_mismatch",
            format!("\"{key}\" is a list: send a JSON array of strings"),
        ));
    }
    let mut rendered = current.clone();
    rendered.extend(set.clone());
    for key in unset {
        rendered.shift_remove(key);
    }
    let issues = injection_issues(&rendered, Some(current));
    if !issues.is_empty() {
        let said: Vec<String> = issues.into_iter().map(|issue| issue.message).collect();
        return Err(Refusal("forbidden_fields", said.join("; ")));
    }
    let sides = keys.into_iter().map(|key| {
        let mut side = Map::new();
        if let Some(before) = current.get(key) {
            side.insert("before".into(), before.clone());
        }
        if let Some(after) = rendered.get(key) {
            side.insert("after".into(), after.clone());
        }
        (key.clone(), Value::Object(side))
    });
    Ok(Some(sides.collect()))
}

fn units(text: &str) -> u32 {
    u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX)
}

/// The byte where the last `count` UTF-16 units before `end` start, on a character.
fn back(body: &str, end: usize, count: usize) -> usize {
    let mut taken = 0;
    body[..end]
        .char_indices()
        .rev()
        .take_while(|(_, c)| {
            taken += c.len_utf16();
            taken <= count
        })
        .last()
        .map_or(end, |(at, _)| at)
}

/// An anchor on exactly `[from, to)`: its end holds on to the last character inside, so that what is
/// typed right after it never becomes part of it.
fn anchor<T: ReadTxn>(of: Roots<'_>, txn: &T, at: u32, assoc: Assoc) -> Result<String, Failure> {
    let index: Option<StickyIndex> = of.body.sticky_index(txn, at, assoc);
    index
        .map(|index| STANDARD.encode(index.encode_v1()))
        .ok_or(Failure::Failed)
}

/// `{"update": .., "texts": [..], "fields": ..}`, or `{"refused": {code, message}}`.
pub(super) fn draft(
    of: Roots<'_>,
    edits: &[TextEdit],
    set: &Map<String, Value>,
    unset: &[String],
    kind: &str,
) -> Result<(Option<Vec<u8>>, Value), Failure> {
    let refused =
        |Refusal(code, message)| Ok((None, json!({"refused": {"code": code, "message": message}})));
    let (body, current) = {
        let txn = of.doc.transact();
        let current: Map<String, Value> = fields(of, &txn).into_iter().collect();
        (of.body.get_string(&txn), current)
    };
    let located = match locate(&body, edits) {
        Ok(located) => located,
        Err(refusal) => return refused(refusal),
    };
    let changed = match check_fields(&current, set, unset, kind) {
        Ok(changed) => changed,
        Err(refusal) => return refused(refusal),
    };

    let scratch = Scratch::copy(of)?;
    let of = scratch.roots();
    let mut txn = of.doc.transact_mut();
    // Back to front, so the earlier offsets still hold.
    for edit in located.iter().rev() {
        let from = units(&body[..edit.from]);
        of.body
            .remove_range(&mut txn, from, units(&body[edit.from..edit.to]));
        of.body.insert(&mut txn, from, edit.replacement);
    }
    for (key, value) in set {
        if let Some(value) = frontmatter_value(value) {
            of.fm.insert(&mut txn, key.as_str(), value);
        }
    }
    for key in unset {
        of.fm.remove(&mut txn, key);
    }

    let mut shift = 0_i64;
    let mut texts = Vec::new();
    for (index, edit) in located.iter().enumerate() {
        let old = &body[edit.from..edit.to];
        // A deletion leaves nothing to find again, so it records its surroundings too; they stop at
        // the neighbouring edits, so that undoing one never depends on another.
        let context = if edit.replacement.is_empty() {
            DELETION_CONTEXT_UNITS
        } else {
            0
        };
        let previous = index.checked_sub(1).map_or(0, |at| located[at].to);
        let left = back(&body, edit.from, context).max(previous);
        let next = located.get(index + 1).map_or(body.len(), |next| next.from);
        let right = (edit.to + cut(&body[edit.to..], context).len()).min(next);
        let (prefix, suffix) = (&body[left..edit.from], &body[edit.to..right]);
        let before = format!("{prefix}{old}{suffix}");
        let after = format!("{prefix}{}{suffix}", edit.replacement);
        let start = i64::from(units(&body[..edit.from])) + shift - i64::from(units(prefix));
        shift += i64::from(units(edit.replacement)) - i64::from(units(old));
        let start = u32::try_from(start).map_err(|_| Failure::Failed)?;
        texts.push(json!({
            "anchorStart": anchor(of, &txn, start, Assoc::After)?,
            "anchorEnd": anchor(of, &txn, start + units(&after), Assoc::Before)?,
            "textBefore": before,
            "textAfter": after,
        }));
    }
    let update = txn.encode_update_v1();
    Ok((Some(update), json!({"texts": texts, "fields": changed})))
}

/// Where a stored relative position is now.
fn position<T: ReadTxn>(txn: &T, encoded: &str) -> Option<u32> {
    let bytes = STANDARD.decode(encoded).ok()?;
    let index = StickyIndex::decode_v1(&bytes).ok()?;
    Some(index.get_offset(txn)?.index)
}

/// The lengths of what two strings share at their start and, past that, at their end.
fn common_ends(a: &[u16], b: &[u16]) -> (usize, usize) {
    let head = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    let shortest = a.len().min(b.len());
    let tail = a
        .iter()
        .rev()
        .zip(b.iter().rev())
        .take(shortest - head)
        .take_while(|(a, b)| a == b)
        .count();
    (head, tail)
}

fn revert_text(of: Roots<'_>, edit: &Undone) -> bool {
    let (Some(start), Some(end), Some(before), Some(after)) = (
        &edit.anchor_start,
        &edit.anchor_end,
        &edit.text_before,
        &edit.text_after,
    ) else {
        return false;
    };
    let mut txn = of.doc.transact_mut();
    let Some(from) = position(&txn, start) else {
        return false;
    };
    let text: Vec<u16> = of.body.get_string(&txn).encode_utf16().collect();
    let old: Vec<u16> = before.encode_utf16().collect();
    let new: Vec<u16> = after.encode_utf16().collect();
    let to = from as usize + new.len();
    // With nothing around it to recognise, a deletion can only be undone on a body that is still empty.
    let untouched = if new.is_empty() {
        text.is_empty()
    } else {
        position(&txn, end).map(|end| end as usize) == Some(to)
            && text.get(from as usize..to) == Some(new.as_slice())
    };
    if !untouched {
        return false;
    }
    // Only what differs is rewritten, so the surroundings keep the anchors of other edits.
    let (head, tail) = common_ends(&old, &new);
    let (Ok(head_units), Ok(removed)) =
        (u32::try_from(head), u32::try_from(new.len() - head - tail))
    else {
        return false;
    };
    let at = from + head_units;
    of.body.remove_range(&mut txn, at, removed);
    let restored = String::from_utf16_lossy(&old[head..old.len() - tail]);
    of.body.insert(&mut txn, at, &restored);
    true
}

fn revert_fields(of: Roots<'_>, changes: &Map<String, Value>) -> bool {
    let mut txn = of.doc.transact_mut();
    let current: Map<String, Value> = fields(of, &txn).into_iter().collect();
    if changes
        .iter()
        .any(|(key, sides)| current.get(key) != sides.get("after"))
    {
        return false;
    }
    for (key, sides) in changes {
        match sides.get("before").and_then(frontmatter_value) {
            Some(before) => {
                of.fm.insert(&mut txn, key.as_str(), before);
            }
            None => {
                of.fm.remove(&mut txn, key);
            }
        }
    }
    true
}

/// The update that undoes every row, or `None` when someone has since changed what the agent wrote.
pub(super) fn revert(of: Roots<'_>, edits: &[Undone]) -> Result<Option<Vec<u8>>, Failure> {
    let scratch = Scratch::copy(of)?;
    let of = scratch.roots();
    let before = of.doc.transact().state_vector();
    let undone = edits.iter().all(|edit| match &edit.fields {
        Some(changes) => revert_fields(of, changes),
        None => revert_text(of, edit),
    });
    Ok(undone.then(|| of.doc.transact().encode_diff_v1(&before)))
}

/// The update that adds `ids` to `justified_by`, and what the field then holds.
pub(super) fn justify(of: Roots<'_>, ids: &[String]) -> Result<(Vec<u8>, Vec<String>), Failure> {
    let scratch = Scratch::copy(of)?;
    let of = scratch.roots();
    let mut txn = of.doc.transact_mut();
    let current: Map<String, Value> = fields(of, &txn).into_iter().collect();
    let mut linked: Vec<String> = Vec::new();
    let held = current.get("justified_by").and_then(Value::as_array);
    for id in held
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .chain(ids.iter().map(String::as_str))
    {
        if !linked.iter().any(|one| one == id) {
            linked.push(id.to_owned());
        }
    }
    let value = frontmatter_value(&json!(linked)).ok_or(Failure::Failed)?;
    of.fm.insert(&mut txn, "justified_by", value);
    Ok((txn.encode_update_v1(), linked))
}
