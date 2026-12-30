//! The working copy of a document as the agent reads it: the Yjs state and updates the collaboration
//! server stored (`reconstruct-ydoc.ts`), the pages of `read_document` (`sections.ts`) and the anchors
//! of a proposal (`comment-anchor.ts`).

use base64::{engine::general_purpose::STANDARD, Engine};
use prdm_agent::ToolError;
use serde_json::{json, Map as JsonMap, Value};
use sqlx::PgPool;
use uuid::Uuid;
use yrs::{
    updates::{decoder::Decode, encoder::Encode},
    Any, Assoc, Doc, GetString, IndexScope, IndexedSequence, Map, Number, OffsetKind, Options, Out,
    StickyIndex, TextRef, Transact, Update,
};

use crate::store::tenant;

/// Room left under the tools' output cap for the index, the fields and the JSON escaping.
const PAGE_MAX_BYTES: usize = 12 * 1024;

pub(super) struct Working {
    doc: Doc,
    text: TextRef,
    pub(super) fields: JsonMap<String, Value>,
    pub(super) body: String,
}

/// A number as JavaScript writes it, and lists and maps of them.
fn json_of(any: &Any) -> Value {
    match any {
        Any::Null | Any::Undefined | Any::Buffer(_) => Value::Null,
        Any::Bool(value) => (*value).into(),
        Any::Number(Number::Int(value)) => (*value).into(),
        #[allow(clippy::cast_possible_truncation)] // whole and within the safe integers
        Any::Number(Number::Float(value)) if value.fract() == 0.0 && value.abs() < 9e15 => {
            (*value as i64).into()
        }
        Any::Number(Number::Float(value)) => (*value).into(),
        Any::String(value) => value.as_ref().into(),
        Any::Array(values) => values.iter().map(json_of).collect(),
        Any::Map(entries) => entries
            .iter()
            .map(|(key, value)| (key.clone(), json_of(value)))
            .collect::<JsonMap<_, _>>()
            .into(),
    }
}

impl Working {
    fn open(state: Option<Vec<u8>>, updates: Vec<Vec<u8>>) -> Result<Self, String> {
        // Yjs counts in UTF-16 and keeps what was deleted: anchors depend on both.
        let options = Options {
            offset_kind: OffsetKind::Utf16,
            skip_gc: true,
            ..Options::default()
        };
        let doc = Doc::with_options(options);
        let fm = doc.get_or_insert_map("fm");
        let text = doc.get_or_insert_text("body");
        {
            let mut txn = doc.transact_mut();
            for bytes in state.into_iter().chain(updates) {
                let update = Update::decode_v1(&bytes).map_err(|error| error.to_string())?;
                txn.apply_update(update)
                    .map_err(|error| error.to_string())?;
            }
        }
        let (fields, body) = {
            let txn = doc.transact();
            let mut fields: Vec<(String, Value)> = fm
                .iter(&txn)
                .filter_map(|(key, value)| match value {
                    Out::Any(any) => Some((key.to_owned(), json_of(&any))),
                    _ => None,
                })
                .collect();
            // `yrs` keeps no order of a map: a fixed one keeps the prefix the provider caches.
            fields.sort_by(|(a, _), (b, _)| {
                let rank = |key: &str| ["id", "type", "title"].iter().position(|k| *k == key);
                (rank(a).unwrap_or(3), a).cmp(&(rank(b).unwrap_or(3), b))
            });
            (fields.into_iter().collect(), text.get_string(&txn))
        };
        Ok(Self {
            doc,
            text,
            fields,
            body,
        })
    }

    pub(super) fn title(&self) -> &str {
        self.fields
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default()
    }

    /// A `Y.RelativePosition` at the byte `at` of the body, in base64.
    pub(super) fn anchor(&self, at: usize) -> String {
        let index = self.body[..at].encode_utf16().count();
        let index = u32::try_from(index).unwrap_or(u32::MAX);
        let txn = self.doc.transact();
        let position = self
            .text
            .sticky_index(&txn, index, Assoc::After)
            // The end of the body is relative to the text itself.
            .unwrap_or_else(|| StickyIndex::new(IndexScope::Root("body".into()), Assoc::After));
        STANDARD.encode(position.encode_v1())
    }
}

/// The working copy right now.
pub(super) async fn load(pool: &PgPool, org: &str, document: Uuid) -> Result<Working, String> {
    let read = async {
        let mut tx = tenant(pool, org).await?;
        let (state, snapshot): (Option<Vec<u8>>, i32) =
            sqlx::query_as("SELECT working_state, snapshot_seq FROM documents WHERE id = $1")
                .bind(document)
                .fetch_one(&mut *tx)
                .await?;
        let updates: Vec<Vec<u8>> = sqlx::query_scalar(
            r#"SELECT "update" FROM doc_updates WHERE document_id = $1 AND seq > $2 ORDER BY seq"#,
        )
        .bind(document)
        .bind(snapshot)
        .fetch_all(&mut *tx)
        .await?;
        Ok::<_, sqlx::Error>((state, updates))
    };
    let (state, updates) = read.await.map_err(|error| error.to_string())?;
    Working::open(state, updates)
}

pub(crate) struct Section {
    pub(crate) heading: String,
    pub(crate) from: usize,
    pub(crate) to: usize,
}

pub(crate) fn sections(lines: &[&str]) -> Vec<Section> {
    let mut starts: Vec<(String, usize)> = Vec::new();
    let mut in_code = false;
    for (index, line) in lines.iter().enumerate() {
        let inner = line.trim_start();
        let level = line.bytes().take_while(|b| *b == b'#').count();
        if inner.starts_with("```") || inner.starts_with("~~~") {
            in_code = !in_code;
        } else if !in_code
            && (1..=6).contains(&level)
            && line[level..].starts_with(char::is_whitespace)
        {
            starts.push((cut(line.trim(), 120).to_owned(), index + 1));
        }
    }
    if starts.first().is_none_or(|(_, line)| *line > 1) {
        starts.insert(0, ("(start)".into(), 1));
    }
    let ends: Vec<usize> = starts
        .iter()
        .skip(1)
        .map(|(_, line)| line - 1)
        .chain([lines.len()])
        .collect();
    starts
        .into_iter()
        .zip(ends)
        .map(|((heading, from), to)| Section { heading, from, to })
        .collect()
}

/// The first `units` UTF-16 units of `text`, without splitting a character.
fn cut(text: &str, units: usize) -> &str {
    let mut taken = 0;
    let end = text.char_indices().find(|(_, c)| {
        taken += c.len_utf16();
        taken > units
    });
    end.map_or(text, |(at, _)| &text[..at])
}

/// Splits numbered lines into pages; a line longer than a page is cut into pieces that keep its number.
fn paginate(lines: &[(usize, &str)]) -> Vec<String> {
    let mut pages = Vec::new();
    let (mut page, mut size) = (Vec::<String>::new(), 0);
    for (number, text) in lines {
        let mut rest = *text;
        loop {
            let piece = cut(rest, PAGE_MAX_BYTES / 4);
            rest = &rest[piece.len()..];
            let rendered = format!("{number}: {piece}");
            let bytes = rendered.len() + 2;
            if size + bytes > PAGE_MAX_BYTES && !page.is_empty() {
                pages.push(page.join("\n"));
                page.clear();
                size = 0;
            }
            size += bytes;
            page.push(rendered);
            if rest.is_empty() {
                break;
            }
        }
    }
    if !page.is_empty() {
        pages.push(page.join("\n"));
    }
    pages
}

/// What `read_document` answers: the whole body when it fits, else an index and the part asked for.
pub(super) fn view(
    fields: &JsonMap<String, Value>,
    body: &str,
    wanted: Option<&[u64]>,
    page: Option<u64>,
) -> Result<Value, ToolError> {
    if body.is_empty() {
        return Ok(json!({ "fields": fields, "body": "(empty document)" }));
    }
    let lines: Vec<&str> = body.split('\n').collect();
    let numbered: Vec<(usize, &str)> = (1..).zip(lines.iter().copied()).collect();
    let index = sections(&lines);
    let there = index.len() as u64;
    if let Some(unknown) = wanted.and_then(|all| all.iter().find(|one| **one > there)) {
        return Err(ToolError::new(
            "no_such_section",
            format!("section {unknown} does not exist: there are {there}"),
        ));
    }
    let chosen: Vec<(usize, &str)> = match wanted {
        Some(wanted) => (1..)
            .zip(&index)
            .filter(|(number, _)| wanted.contains(number))
            .flat_map(|(_, section)| numbered[section.from - 1..section.to].iter().copied())
            .collect(),
        None => numbered,
    };
    let pages = paginate(&chosen);
    let total = pages.len() as u64;
    let number = page.unwrap_or(1);
    let Some(text) = usize::try_from(number - 1)
        .ok()
        .and_then(|at| pages.get(at))
    else {
        return Err(ToolError::new(
            "no_such_page",
            format!("page {number} does not exist: there are {total}"),
        ));
    };
    if wanted.is_none() && page.is_none() && total == 1 {
        return Ok(json!({ "fields": fields, "body": text }));
    }
    let mut out = JsonMap::new();
    out.insert("fields".into(), Value::Object(fields.clone()));
    if wanted.is_none() {
        let index: Vec<Value> = (1..)
            .zip(&index)
            .map(|(section, s): (u64, &Section)| {
                json!({ "section": section, "heading": s.heading, "fromLine": s.from, "toLine": s.to })
            })
            .collect();
        out.insert("sections".into(), index.into());
    }
    out.insert("body".into(), text.clone().into());
    out.insert("page".into(), number.into());
    out.insert("pages".into(), total.into());
    if total > number {
        out.insert(
            "more".into(),
            format!(
                "call read_document again with page {}, or with sections: [numbers from the index]",
                number + 1
            )
            .into(),
        );
    }
    Ok(out.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_a_long_document_as_node_does() {
        let cases: Value =
            serde_json::from_str(include_str!("../../shared/agent-cases.json")).unwrap();
        let fields = JsonMap::from_iter([("title".to_owned(), Value::from("t"))]);
        for case in cases["views"].as_array().unwrap() {
            let lines = cases["bodies"][case["body"].as_str().unwrap()]
                .as_array()
                .unwrap();
            let body: Vec<&str> = lines.iter().map(|line| line.as_str().unwrap()).collect();
            let wanted: Option<Vec<u64>> = case["input"]["sections"]
                .as_array()
                .map(|all| all.iter().filter_map(Value::as_u64).collect());
            let page = case["input"]["page"].as_u64();
            let ours = view(&fields, &body.join("\n"), wanted.as_deref(), page);
            match ours {
                Ok(ours) => assert_eq!(ours.to_string(), case["output"], "{}", case["input"]),
                Err(error) => assert_eq!(
                    json!({ "code": error.code, "message": error.message }),
                    case["error"]
                ),
            }
        }
    }
}
