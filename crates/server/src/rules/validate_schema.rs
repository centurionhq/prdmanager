//! `frontmatterSchema` of `domain/schema.ts`, with the messages of zod.

use serde_json::{Map, Value};

use super::frontmatter_hash::js_regex;
use super::frontmatter_yaml::Yaml;

const KINDS: [&str; 9] = ["MRD", "PRD", "FR", "BC", "SDD", "ADR", "WO", "ART", "FB"];
const WORK_ORDER_STATUSES: &[&str] = &["pending", "in_progress", "done", "out_of_sync", "archived"];
const COMMIT_EVIDENCE: &[&str] = &["verificada", "declarada"];
const ARCHIVE_CATEGORIES: &[&str] = &["resuelto_sin_commit", "descartada", "duplicada"];
const ARTIFACT_SOURCES: &[&str] = &["meeting", "email", "slack", "call", "doc", "other"];

/// A pattern a string must match and what is said when it does not.
type Pattern = (&'static str, &'static str);

const DOC_ID: Pattern = (
    r"^(MRD|PRD|FR|BC|SDD|ADR|WO|ART|FB)-[0-9]{3,9}$",
    "invalid document id (expected e.g. PRD-001)",
);
const TITLE: Pattern = (
    r"^[^\x00-\x1f\x7f]+$",
    "title must not contain control characters or newlines",
);
const CLOSED_BY: Pattern = (
    r"^(agent|dev):[A-Za-z0-9._-]{1,64}$",
    "closed_by must look like agent:name or dev:name",
);
const ASSIGNED_TO: Pattern = (
    CLOSED_BY.0,
    "assigned_to must look like agent:name or dev:name",
);
const ARCHIVED_BY: Pattern = (
    CLOSED_BY.0,
    "archived_by must look like agent:name or dev:name",
);
const SHA: Pattern = (
    "^[0-9a-f]{7,40}$",
    "Invalid string: must match pattern /^[0-9a-f]{7,40}$/",
);
const HASH: Pattern = (
    "^[0-9a-f]{64}$",
    "Invalid string: must match pattern /^[0-9a-f]{64}$/",
);

#[derive(Clone, Copy)]
struct Text {
    min: Option<usize>,
    max: Option<usize>,
    pattern: Option<Pattern>,
}

const ANY: Text = Text {
    min: None,
    max: None,
    pattern: None,
};

const fn up_to(max: usize) -> Text {
    Text {
        max: Some(max),
        ..ANY
    }
}

const fn like(pattern: Pattern) -> Text {
    Text {
        pattern: Some(pattern),
        ..ANY
    }
}

const PATH: Text = Text {
    min: Some(1),
    ..up_to(300)
};

#[derive(Clone, Copy)]
enum Shape {
    Text(Text),
    Choice(&'static [&'static str]),
    Flag,
    /// A string or a date, which keeps its day.
    Day,
    /// A string or a date, which keeps its instant.
    Timestamp,
    List {
        item: Text,
        min: Option<(usize, Option<&'static str>)>,
        max: Option<usize>,
    },
    Hashes,
}

const fn list(item: Text) -> Shape {
    Shape::List {
        item,
        min: None,
        max: None,
    }
}

const fn at_least_one(message: &'static str) -> Shape {
    Shape::List {
        item: like(DOC_ID),
        min: Some((1, Some(message))),
        max: None,
    }
}

#[derive(Clone, Copy)]
enum Absent {
    Fails,
    Omitted,
    EmptyList,
    EmptyMap,
    Word(&'static str),
}

struct Field(&'static str, Shape, Absent);

use Absent::{EmptyList, EmptyMap, Fails, Omitted, Word};

const fn optional(name: &'static str, shape: Shape) -> Field {
    Field(name, shape, Omitted)
}

const fn ids(name: &'static str) -> Field {
    Field(name, list(like(DOC_ID)), EmptyList)
}

/// The fields every kind has, before and after `status`.
const ID_TITLE: &[Field] = &[
    Field("id", Shape::Text(like(DOC_ID)), Fails),
    Field(
        "title",
        Shape::Text(Text {
            min: Some(1),
            max: Some(300),
            pattern: Some(TITLE),
        }),
        Fails,
    ),
];
const STATUS: Field = optional("status", Shape::Text(up_to(40)));
const WO_STATUS: Field = Field(
    "status",
    Shape::Choice(WORK_ORDER_STATUSES),
    Word("pending"),
);
const DATED: &[Field] = &[
    optional("created_at", Shape::Day),
    Field("tags", list(up_to(60)), EmptyList),
];

const JUSTIFIED_BY: Field = optional("justified_by", list(like(DOC_ID)));
const CLOSED_AT: Field = optional("closed_at", Shape::Timestamp);
const CLOSED_BY_FIELD: Field = optional("closed_by", Shape::Text(like(CLOSED_BY)));
const CLOSE_REASON: Field = optional("close_reason", Shape::Text(up_to(2000)));
const CLOSED_FORCED: Field = optional("closed_forced", Shape::Flag);

const FEATURE: &[Field] = &[
    ids("implements"),
    ids("evolves_from"),
    JUSTIFIED_BY,
    CLOSED_AT,
    CLOSED_BY_FIELD,
    CLOSE_REASON,
    CLOSED_FORCED,
];
const BUSINESS_CASE: &[Field] = &[
    JUSTIFIED_BY,
    CLOSED_AT,
    CLOSED_BY_FIELD,
    CLOSE_REASON,
    CLOSED_FORCED,
];
const BLUEPRINT: &[Field] = &[
    Field(
        "architects",
        at_least_one("a blueprint must architect at least one feature"),
        Fails,
    ),
    Field("impacts_paths", list(PATH), EmptyList),
];
const WORK_ORDER: &[Field] = &[
    Field(
        "implements",
        at_least_one("a work order must implement at least one blueprint"),
        Fails,
    ),
    optional("assigned_to", Shape::Text(like(ASSIGNED_TO))),
    optional("claimed_at", Shape::Timestamp),
    optional("completed_at", Shape::Timestamp),
    Field("resolved_by", list(like(SHA)), EmptyList),
    optional("commit_evidence", Shape::Choice(COMMIT_EVIDENCE)),
    Field("impacts_paths", list(PATH), EmptyList),
    optional("source_task", Shape::Text(up_to(64))),
    Field("blueprint_hashes", Shape::Hashes, EmptyMap),
    optional("archived_at", Shape::Timestamp),
    optional("archived_by", Shape::Text(like(ARCHIVED_BY))),
    optional("archive_category", Shape::Choice(ARCHIVE_CATEGORIES)),
    optional("archive_reason", Shape::Text(up_to(2000))),
];
const ARTIFACT: &[Field] = &[
    Field("source", Shape::Choice(ARTIFACT_SOURCES), Word("other")),
    ids("provides_context_for"),
    optional("root", Shape::Flag),
];
const FEEDBACK: &[Field] = &[
    Field(
        "source",
        Shape::Text(Text {
            min: Some(1),
            ..up_to(60)
        }),
        Word("other"),
    ),
    optional("customer", Shape::Text(up_to(120))),
    ids("informs"),
    optional("root", Shape::Flag),
    optional("duplicate_of", Shape::Text(like(DOC_ID))),
    optional("dismiss_reason", Shape::Text(up_to(2000))),
    CLOSE_REASON,
    optional(
        "resolved_by",
        Shape::List {
            item: PATH,
            min: None,
            max: Some(20),
        },
    ),
    CLOSED_AT,
    CLOSED_BY_FIELD,
];

fn type_name(value: Option<&Yaml>) -> &'static str {
    match value {
        None => "undefined",
        Some(Yaml::Null) => "null",
        Some(Yaml::Bool(_)) => "boolean",
        Some(Yaml::Number(n)) if n.is_nan() => "NaN",
        Some(Yaml::Number(n)) if n.is_infinite() && *n < 0.0 => "-Infinity",
        Some(Yaml::Number(n)) if n.is_infinite() => "Infinity",
        Some(Yaml::Number(_)) => "number",
        Some(Yaml::String(_)) => "string",
        Some(Yaml::Date(_)) => "Date",
        Some(Yaml::Seq(_)) => "array",
        Some(Yaml::Map(_)) => "object",
    }
}

#[derive(Default)]
struct Issues(Vec<String>);

impl Issues {
    fn push(&mut self, path: &str, message: &str) {
        self.0.push(format!("{path}: {message}"));
    }

    fn expected(&mut self, path: &str, expected: &str, value: Option<&Yaml>) {
        let received = type_name(value);
        self.push(
            path,
            &format!("Invalid input: expected {expected}, received {received}"),
        );
    }

    /// zod's length checks, which run over anything that has a length, whatever its type. True when
    /// one failed.
    fn length(
        &mut self,
        path: &str,
        value: Option<&Yaml>,
        min: Option<(usize, Option<&str>)>,
        max: Option<usize>,
    ) -> bool {
        #[allow(clippy::cast_precision_loss)]
        let size = |n: usize| n as f64;
        let (length, origin, unit) = match value {
            Some(Yaml::String(text)) => (size(text.chars().count()), "string", Some("characters")),
            Some(Yaml::Seq(items)) => (size(items.len()), "array", Some("items")),
            Some(map @ Yaml::Map(_)) => match map.get("length") {
                Some(Yaml::Number(n)) => (*n, "unknown", None),
                _ => return false,
            },
            _ => return false,
        };
        let describe = |sign: &str, limit: usize| match unit {
            Some(unit) => format!("expected {origin} to have {sign}{limit} {unit}"),
            None => format!("expected {origin} to be {sign}{limit}"),
        };
        let mut failed = false;
        if let Some((limit, message)) = min.filter(|(limit, _)| length < size(*limit)) {
            let text = message.map_or_else(
                || format!("Too small: {}", describe(">=", limit)),
                str::to_string,
            );
            self.push(path, &text);
            failed = true;
        }
        if let Some(limit) = max.filter(|limit| length > size(*limit)) {
            self.push(path, &format!("Too big: {}", describe("<=", limit)));
            failed = true;
        }
        failed
    }

    fn text(&mut self, path: &str, value: Option<&Yaml>, rule: Text) {
        let text = value.and_then(Yaml::as_str);
        if text.is_none() {
            self.expected(path, "string", value);
        }
        self.length(path, value, rule.min.map(|min| (min, None)), rule.max);
        if let (Some(text), Some((pattern, message))) = (text, rule.pattern) {
            if !js_regex(pattern).is_match(text) {
                self.push(path, message);
            }
        }
    }

    /// The parsed value of a field. It is only meaningful when no issue was added.
    fn field(&mut self, name: &str, shape: Shape, value: &Yaml) -> Value {
        let given = Some(value);
        match shape {
            Shape::Text(rule) => self.text(name, given, rule),
            Shape::Choice(options) => {
                if !value.as_str().is_some_and(|v| options.contains(&v)) {
                    let listed = options.map_quoted();
                    self.push(name, &format!("Invalid option: expected one of {listed}"));
                }
            }
            Shape::Flag => {
                if !matches!(value, Yaml::Bool(_)) {
                    self.expected(name, "boolean", given);
                }
            }
            Shape::Day | Shape::Timestamp => match value {
                Yaml::Date(date) if matches!(shape, Shape::Day) => {
                    return Value::from(date.get(..10).unwrap_or(date));
                }
                Yaml::String(_) | Yaml::Date(_) => {}
                _ => self.push(name, "Invalid input"),
            },
            Shape::List { item, min, max } => {
                let Yaml::Seq(items) = value else {
                    self.expected(name, "array", given);
                    self.length(name, given, min, max);
                    return Value::Null;
                };
                // A list of the wrong size is not looked into.
                if !self.length(name, given, min, max) {
                    for (position, element) in items.iter().enumerate() {
                        self.text(&format!("{name}.{position}"), Some(element), item);
                    }
                }
            }
            Shape::Hashes => self.hashes(name, value),
        }
        json(value)
    }

    fn hashes(&mut self, name: &str, value: &Yaml) {
        let Yaml::Map(entries) = value else {
            self.expected(name, "record", Some(value));
            return;
        };
        let entries = entries.iter().map(|(key, hash)| (key, hash));
        for (key, hash) in super::frontmatter_js::js_entries(entries) {
            let path = format!("{name}.{key}");
            if js_regex(DOC_ID.0).is_match(key) {
                self.text(&path, Some(hash), like(HASH));
            } else {
                self.push(&path, "Invalid key in record");
            }
        }
    }
}

trait Quoted {
    fn map_quoted(&self) -> String;
}

impl Quoted for [&str] {
    fn map_quoted(&self) -> String {
        let quoted: Vec<_> = self.iter().map(|option| format!("\"{option}\"")).collect();
        quoted.join("|")
    }
}

/// The value as JSON; only strings, booleans, lists and maps survive the schema.
fn json(value: &Yaml) -> Value {
    match value {
        Yaml::Null | Yaml::Number(_) => Value::Null,
        Yaml::Bool(flag) => Value::from(*flag),
        Yaml::String(text) | Yaml::Date(text) => Value::from(text.as_str()),
        Yaml::Seq(items) => Value::Array(items.iter().map(json).collect()),
        Yaml::Map(entries) => Value::Object(
            entries
                .iter()
                .map(|(key, value)| (key.clone(), json(value)))
                .collect(),
        ),
    }
}

fn is_blueprint_or_work_order(kind: &str) -> bool {
    matches!(kind, "SDD" | "ADR" | "WO")
}

/// The legacy spellings: `governs` for `impacts_paths`, and a work order in `todo`.
fn without_aliases(entries: &[(String, Yaml)], kind: &str) -> Vec<(String, Yaml)> {
    let has_impacts = entries.iter().any(|(key, _)| key == "impacts_paths");
    entries
        .iter()
        .map(|(key, value)| match key.as_str() {
            "governs" if is_blueprint_or_work_order(kind) && !has_impacts => {
                ("impacts_paths".to_string(), value.clone())
            }
            "status" if kind == "WO" && value.as_str() == Some("todo") => {
                (key.clone(), Yaml::String("pending".to_string()))
            }
            _ => (key.clone(), value.clone()),
        })
        .collect()
}

/// The frontmatter the schema keeps, with its defaults, in the order of the schema.
///
/// # Errors
/// Every issue, as `path: message` joined by `"; "`.
pub fn parse_frontmatter(
    entries: &[(String, Yaml)],
    kind: &str,
) -> Result<Map<String, Value>, String> {
    let Some(kind) = KINDS.into_iter().find(|k| *k == kind) else {
        let expected: Vec<_> = KINDS.iter().map(|k| format!("'{k}'")).collect();
        return Err(format!(
            "type: Invalid discriminator value. Expected {}",
            expected.join(" | ")
        ));
    };
    let entries = without_aliases(entries, kind);
    let own = match kind {
        "MRD" | "PRD" | "FR" => FEATURE,
        "BC" => BUSINESS_CASE,
        "SDD" | "ADR" => BLUEPRINT,
        "WO" => WORK_ORDER,
        "ART" => ARTIFACT,
        _ => FEEDBACK,
    };
    let status = if kind == "WO" { &WO_STATUS } else { &STATUS };
    let discriminator = Field("type", Shape::Text(ANY), Fails);
    let fields = ID_TITLE
        .iter()
        .chain([status])
        .chain(DATED)
        .chain([&discriminator])
        .chain(own);

    let mut issues = Issues::default();
    let mut parsed = Map::new();
    for Field(name, shape, absent) in fields {
        let given = entries.iter().find(|(key, _)| key == name).map(|(_, v)| v);
        let value = match (given, absent) {
            (Some(value), _) => issues.field(name, *shape, value),
            (None, Omitted) => continue,
            (None, EmptyList) => Value::Array(Vec::new()),
            (None, EmptyMap) => Value::Object(Map::new()),
            (None, Word(word)) => Value::from(*word),
            (None, Fails) => {
                let expected = match shape {
                    Shape::List { .. } => "array",
                    _ => "string",
                };
                issues.expected(name, expected, None);
                continue;
            }
        };
        parsed.insert((*name).to_string(), value);
    }
    if issues.0.is_empty() {
        Ok(parsed)
    } else {
        Err(issues.0.join("; "))
    }
}
