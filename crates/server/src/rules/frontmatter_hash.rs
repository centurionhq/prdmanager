//! `normalizeText`, `sha256` and `contentHash` of `packages/core`.

use std::borrow::Cow;
use std::fmt::Write as _;
use std::sync::LazyLock;

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use super::frontmatter_js::{is_js_space, js_trim, object, JS_SPACE};

/// Fields the lifecycle writes: they never make a document look changed.
const VOLATILE_FIELDS: [&str; 15] = [
    "status",
    "assigned_to",
    "claimed_at",
    "completed_at",
    "resolved_by",
    "commit_evidence",
    "blueprint_hashes",
    "closed_at",
    "closed_by",
    "archived_at",
    "archived_by",
    "archive_category",
    "archive_reason",
    "close_reason",
    "closed_forced",
];

#[must_use]
pub fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .fold(String::with_capacity(64), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

#[must_use]
pub fn normalize_text(text: &str) -> String {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<_> = unified
        .split('\n')
        .map(|line| line.trim_end_matches(is_js_space))
        .collect();
    js_trim(&lines.join("\n")).to_string()
}

/// A regular expression written in the source: `\s` of JavaScript is spelled `{s}`.
#[allow(clippy::missing_panics_doc)]
pub(crate) fn js_regex(pattern: &str) -> regex::Regex {
    regex::Regex::new(&pattern.replace("{s}", JS_SPACE)).expect("a fixed pattern")
}

pub(crate) static TASKS_HEADING: LazyLock<regex::Regex> =
    LazyLock::new(|| js_regex(r"(?m)^##[{s}]+(?i-u:Tareas|Tasks)[{s}]*$"));
static NEXT_HEADING: LazyLock<regex::Regex> =
    LazyLock::new(|| js_regex(r"(?m)^##[{s}]+[^\n\r\x{2028}\x{2029}]+"));

/// What comes before the section that `heading` opens, the section, and what comes after it.
pub(crate) fn section<'a>(
    body: &'a str,
    heading: &regex::Regex,
) -> Option<(&'a str, &'a str, &'a str)> {
    let found = heading.find(body)?;
    let rest = &body[found.end()..];
    let end = NEXT_HEADING
        .find(rest)
        .map_or(rest.len(), |next| next.start());
    Some((&body[..found.start()], &rest[..end], &rest[end..]))
}

/// The `## Tareas`/`## Tasks` section of a body.
pub(crate) fn tasks_section(body: &str) -> Option<&str> {
    section(body, &TASKS_HEADING).map(|(_, tasks, _)| tasks)
}

/// The hash of a parsed frontmatter and its normalized body. A blueprint leaves its tasks out, so
/// checking them off does not invalidate its work orders.
#[must_use]
pub fn content_hash(frontmatter: &Map<String, Value>, body: &str) -> String {
    let blueprint = matches!(
        frontmatter.get("type").and_then(Value::as_str),
        Some("SDD" | "ADR")
    );
    let hashed = match section(body, &TASKS_HEADING) {
        Some((before, _, after)) if blueprint => Cow::Owned(format!("{before}{after}")),
        _ => Cow::Borrowed(body),
    };
    let governs = "governs".to_string();
    let mut stable: Vec<(&String, &Value)> = frontmatter
        .iter()
        .filter(|(key, _)| !VOLATILE_FIELDS.contains(&key.as_str()))
        .map(|(key, value)| match key.as_str() {
            "impacts_paths" => (&governs, value),
            _ => (key, value),
        })
        .collect();
    // For the schema's keys, lower case and `_`, `localeCompare` is the order of the bytes.
    stable.sort_by(|a, b| a.0.cmp(b.0));
    let mut text = String::new();
    object(&mut text, stable.into_iter());
    text.push('\n');
    text.push_str(&hashed);
    sha256_hex(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../shared/cases.json")).unwrap()
    }

    #[test]
    fn normalizes_and_hashes_text_as_node_does() {
        for case in cases()["hash"].as_array().unwrap() {
            let text = case["text"].as_str().unwrap();
            assert_eq!(normalize_text(text), case["normalized"]);
            assert_eq!(sha256_hex(text), case["sha256"]);
        }
    }

    #[test]
    fn hashes_every_parsed_document_as_node_does() {
        for case in cases()["parse"].as_array().unwrap() {
            let node = &case["result"]["doc"]["node"];
            if node.is_null() {
                continue;
            }
            let frontmatter = case["result"]["doc"]["frontmatter"].as_object().unwrap();
            let body = node["body"].as_str().unwrap();
            assert_eq!(
                content_hash(frontmatter, body),
                node["contentHash"],
                "{}",
                case["name"]
            );
        }
    }
}
