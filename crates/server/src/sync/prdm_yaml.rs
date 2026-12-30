//! What the import takes from `.prdm.yaml`: the folders and the grandfathered documents, validated as
//! `parseProjectFile` of `@prdm/core` does (YAML 1.2, core schema), with the messages of its schema.
//! A syntax error keeps the wording of this parser, not that of the `yaml` package.

use std::{collections::BTreeMap, sync::LazyLock};

use regex::Regex;
use serde_json::{json, Map, Number, Value};
use yaml_rust2::{
    parser::{Event, Parser, Tag},
    scanner::TScalarStyle,
};

/// `MAX_PROJECT_FILE_BYTES`.
const MAX_BYTES: usize = 64 * 1024;
/// Deeper than any project file, shallow enough for the stack.
const MAX_DEPTH: usize = 64;
const CORE_TAG: &str = "tag:yaml.org,2002:";
/// `DEFAULT_FOLDERS`, below `docs_dir`, in the order of `DOC_KINDS`.
const FOLDERS: [(&str, &str); 9] = [
    ("MRD", "mrd"),
    ("PRD", "prd"),
    ("FR", "fr"),
    ("BC", "business-case"),
    ("SDD", "sdd"),
    ("ADR", "adr"),
    ("WO", "work-orders"),
    ("FB", "feedback"),
    ("ART", "artifacts"),
];

fn fixed(pattern: &str) -> Regex {
    Regex::new(pattern).expect("fixed")
}

static DOC_ID: LazyLock<Regex> =
    LazyLock::new(|| fixed(r"^(MRD|PRD|FR|BC|SDD|ADR|WO|ART|FB)-[0-9]{3,9}$"));
static HASH: LazyLock<Regex> = LazyLock::new(|| fixed("^[0-9a-f]{64}$"));
static SHA: LazyLock<Regex> = LazyLock::new(|| fixed("^[0-9a-f]{7,40}$"));
static PROJECT_ID: LazyLock<Regex> = LazyLock::new(|| fixed("^prj_[0-9a-f]{16}$"));
static SECRET: LazyLock<Regex> = LazyLock::new(|| fixed("(?i)neo4j|password|secret"));
static INT: LazyLock<Regex> = LazyLock::new(|| fixed("^(0o[0-7]+|[-+]?[0-9]+|0x[0-9a-fA-F]+)$"));
static FLOAT: LazyLock<Regex> = LazyLock::new(|| {
    fixed(
        r"^([-+]?(\.[0-9]+|[0-9]+(\.[0-9]*)?)([eE][-+]?[0-9]+)?|[-+]?\.(inf|Inf|INF)|\.nan|\.NaN|\.NAN)$",
    )
});

pub(super) struct ProjectFile {
    /// The folder of each kind of document.
    pub folders: BTreeMap<&'static str, String>,
    /// `[{id, hash}]`, as the settings of a project keep them.
    pub grandfathered: Vec<Value>,
}

/// No NUL, no backslash, relative and without `.`, `..` or empty segments.
pub(super) fn safe_path(path: &str) -> bool {
    !path.contains(['\0', '\\']) && path.split('/').all(|part| !matches!(part, "" | "." | ".."))
}

/// What an unquoted scalar is in the core schema of YAML 1.2.
fn plain(text: String) -> Value {
    match text.as_str() {
        "" | "~" | "null" | "Null" | "NULL" => Value::Null,
        "true" | "True" | "TRUE" => Value::Bool(true),
        "false" | "False" | "FALSE" => Value::Bool(false),
        _ if INT.is_match(&text) || FLOAT.is_match(&text) => number(&text),
        _ => Value::String(text),
    }
}

/// A number that is not finite is null: the schema takes neither.
fn number(text: &str) -> Value {
    let based = |digits: &str, base| u64::from_str_radix(digits, base).ok();
    let parsed = if let Some(hex) = text.strip_prefix("0x") {
        based(hex, 16).map(Number::from)
    } else if let Some(octal) = text.strip_prefix("0o") {
        based(octal, 8).map(Number::from)
    } else {
        let float = text.parse::<f64>().ok();
        match text.parse::<i64>() {
            Ok(integer) => Some(Number::from(integer)),
            Err(_) => float.and_then(Number::from_f64),
        }
    };
    parsed.map_or(Value::Null, Value::Number)
}

fn scalar(text: String, style: TScalarStyle, tag: Option<&Tag>) -> Result<Value, String> {
    let resolved = |text: String| match style {
        TScalarStyle::Plain => plain(text),
        _ => Value::String(text),
    };
    match tag {
        None => Ok(resolved(text)),
        Some(tag) if tag.handle == CORE_TAG && tag.suffix == "str" => Ok(Value::String(text)),
        Some(tag) if tag.handle == CORE_TAG => Ok(plain(text)),
        Some(_) => Err("custom YAML tags are not allowed".to_owned()),
    }
}

struct Events<'a>(Parser<std::str::Chars<'a>>);

impl Events<'_> {
    fn next(&mut self) -> Result<Event, String> {
        let (event, _) = self.0.next_token().map_err(|error| error.to_string())?;
        Ok(event)
    }

    fn node(&mut self, event: Event, depth: usize) -> Result<Value, String> {
        if depth > MAX_DEPTH {
            return Err("the document is nested too deeply".to_owned());
        }
        let anchored = "YAML anchors and aliases are not allowed";
        let own = |tag: Option<Tag>| match tag {
            Some(tag) if tag.handle != CORE_TAG => {
                Err("custom YAML tags are not allowed".to_owned())
            }
            _ => Ok(()),
        };
        match event {
            Event::Alias(_) => Err(anchored.to_owned()),
            Event::Scalar(_, _, anchor, _)
            | Event::SequenceStart(anchor, _)
            | Event::MappingStart(anchor, _)
                if anchor > 0 =>
            {
                Err(anchored.to_owned())
            }
            Event::Scalar(text, style, _, tag) => scalar(text, style, tag.as_ref()),
            Event::SequenceStart(_, tag) => {
                own(tag)?;
                let mut items = Vec::new();
                loop {
                    match self.next()? {
                        Event::SequenceEnd => return Ok(Value::Array(items)),
                        event => items.push(self.node(event, depth + 1)?),
                    }
                }
            }
            Event::MappingStart(_, tag) => {
                own(tag)?;
                let mut entries = Map::new();
                loop {
                    let event = self.next()?;
                    if event == Event::MappingEnd {
                        return Ok(Value::Object(entries));
                    }
                    let name = match self.node(event, depth + 1)? {
                        Value::String(text) => text,
                        Value::Array(_) | Value::Object(_) => {
                            return Err("a mapping key must be a scalar".to_owned());
                        }
                        other => other.to_string(),
                    };
                    let event = self.next()?;
                    let value = self.node(event, depth + 1)?;
                    if entries.insert(name, value).is_some() {
                        return Err("Map keys must be unique".to_owned());
                    }
                }
            }
            _ => Err("unexpected end of the document".to_owned()),
        }
    }
}

/// The single document of `source`; an empty one is null.
fn load(source: &str) -> Result<Value, String> {
    let mut events = Events(Parser::new_from_str(source));
    let mut document = None;
    loop {
        match events.next()? {
            Event::StreamEnd => return Ok(document.unwrap_or(Value::Null)),
            Event::DocumentStart if document.is_some() => {
                return Err("Source contains multiple documents".to_owned());
            }
            Event::Nothing | Event::StreamStart | Event::DocumentStart | Event::DocumentEnd => {}
            event => document = Some(events.node(event, 0)?),
        }
    }
}

/// The first key anywhere that names a secret.
fn secret_key(value: &Value, path: &str) -> Option<String> {
    value.as_object()?.iter().find_map(|(key, child)| {
        let path = if path.is_empty() {
            key.clone()
        } else {
            format!("{path}.{key}")
        };
        if SECRET.is_match(key) {
            Some(path)
        } else {
            secret_key(child, &path)
        }
    })
}

/// The issues of the schema, in the words of zod.
#[derive(Default)]
struct Issues(Vec<String>);

fn received(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

impl Issues {
    fn add(&mut self, path: &str, message: impl std::fmt::Display) {
        self.0.push(format!("{path}: {message}"));
    }

    fn expected(&mut self, path: &str, kind: &str, value: Option<&Value>) {
        let received = received(value);
        self.add(
            path,
            format!("Invalid input: expected {kind}, received {received}"),
        );
    }

    /// A `z.strictObject` with `keys`.
    fn object<'a>(
        &mut self,
        path: &str,
        value: Option<&'a Value>,
        keys: &[&str],
        check: impl FnOnce(&mut Self, &'a Map<String, Value>),
    ) {
        let Some(Value::Object(map)) = value else {
            return self.expected(path, "object", value);
        };
        check(self, map);
        let unknown: Vec<String> = map
            .keys()
            .filter(|key| !keys.contains(&key.as_str()))
            .map(|key| format!("\"{key}\""))
            .collect();
        if !unknown.is_empty() {
            let plural = if unknown.len() > 1 { "s" } else { "" };
            let unknown = unknown.join(", ");
            self.add(path, format!("Unrecognized key{plural}: {unknown}"));
        }
    }

    /// A string of at least `min` characters.
    fn text<'a>(&mut self, path: &str, value: Option<&'a Value>, min: usize) -> Option<&'a str> {
        let Some(Value::String(text)) = value else {
            self.expected(path, "string", value);
            return None;
        };
        if text.encode_utf16().count() < min {
            self.add(
                path,
                format!("Too small: expected string to have >={min} characters"),
            );
        }
        Some(text)
    }

    fn matching(&mut self, path: &str, value: Option<&Value>, pattern: &Regex, message: &str) {
        if let Some(text) = self.text(path, value, 0) {
            if !pattern.is_match(text) {
                self.add(path, message);
            }
        }
    }

    /// A number; `low` and `high` are the bound and how zod names what is past it.
    fn number(
        &mut self,
        path: &str,
        value: &Value,
        integer: bool,
        low: (f64, bool),
        high: Option<f64>,
    ) {
        let Some(number) = value.as_f64() else {
            return self.expected(path, "number", Some(value));
        };
        if integer && number.fract() != 0.0 {
            return self.add(path, "Invalid input: expected int, received number");
        }
        let (min, exclusive) = low;
        if number < min || (exclusive && number <= min) {
            let sign = if exclusive { ">" } else { ">=" };
            self.add(
                path,
                format!("Too small: expected number to be {sign}{min}"),
            );
        }
        if let Some(max) = high.filter(|max| number > *max) {
            self.add(path, format!("Too big: expected number to be <={max}"));
        }
    }
}

fn identity(issues: &mut Issues, value: Option<&Value>) {
    issues.object("project", value, &["id", "name"], |issues, map| {
        let message = "invalid project id (expected prj_ followed by 16 hex chars)";
        issues.matching("project.id", map.get("id"), &PROJECT_ID, message);
        if let Some(name) = issues.text("project.name", map.get("name"), 1) {
            if name.encode_utf16().count() > 100 {
                let message = "Too big: expected string to have <=100 characters";
                issues.add("project.name", message);
            }
            if name.chars().any(|c| c < ' ' || c == '\u{7f}') {
                let message = "must be printable text with no line breaks or control characters";
                issues.add("project.name", message);
            }
        }
    });
}

/// An absent section is all defaults.
fn section<'a>(
    issues: &mut Issues,
    root: &'a Map<String, Value>,
    name: &str,
    keys: &[&str],
    check: impl FnOnce(&mut Issues, &'a Map<String, Value>),
) {
    if let Some(value) = root.get(name) {
        issues.object(name, Some(value), keys, check);
    }
}

fn settings(issues: &mut Issues, root: &Map<String, Value>) {
    let git = ["max_commits", "enforce_refs", "enforce_refs_since"];
    section(issues, root, "git", &git, |issues, map| {
        if let Some(value) = map.get("max_commits") {
            let path = "git.max_commits";
            issues.number(path, value, true, (0.0, true), Some(100_000.0));
        }
        if let Some(value) = map.get("enforce_refs").filter(|value| !value.is_boolean()) {
            issues.expected("git.enforce_refs", "boolean", Some(value));
        }
        let since = map
            .get("enforce_refs_since")
            .filter(|value| !value.is_null());
        if since.is_some_and(|since| !since.as_str().is_some_and(|sha| SHA.is_match(sha))) {
            issues.add("git.enforce_refs_since", "Invalid input");
        }
    });
    let triage = [
        ("auto_link_min_score", false, (0.0, true), None),
        ("auto_link_margin", false, (1.0, false), None),
        ("max_candidates", true, (1.0, false), Some(50.0)),
        ("min_matched_terms", true, (0.0, false), None),
    ];
    let lifecycle = |issues: &mut Issues| {
        section(
            issues,
            root,
            "lifecycle",
            &["grandfathered"],
            |issues, map| {
                let path = "lifecycle.grandfathered";
                let Some(value) = map.get("grandfathered") else {
                    return;
                };
                let Value::Array(list) = value else {
                    return issues.expected(path, "array", Some(value));
                };
                for (index, entry) in list.iter().enumerate() {
                    let path = format!("{path}.{index}");
                    issues.object(&path, Some(entry), &["id", "hash"], |issues, entry| {
                        let message = "invalid document id (expected e.g. PRD-001)";
                        let id = format!("{path}.id");
                        issues.matching(&id, entry.get("id"), &DOC_ID, message);
                        let hash = format!("{path}.hash");
                        issues.matching(
                            &hash,
                            entry.get("hash"),
                            &HASH,
                            "expected 64 hex characters",
                        );
                    });
                }
            },
        );
    };
    numbers(issues, root, "triage", &triage);
    lifecycle(issues);
    let authoring = [
        ("draft_ttl_minutes", true, (1.0, false), Some(1440.0)),
        ("max_drafts", true, (1.0, false), Some(200.0)),
        ("max_draft_bytes", true, (1024.0, false), Some(1_048_576.0)),
    ];
    numbers(issues, root, "authoring", &authoring);
}

/// A section of numbers only: name, whether an integer, and its bounds.
type Bounds = (&'static str, bool, (f64, bool), Option<f64>);

fn numbers(issues: &mut Issues, root: &Map<String, Value>, name: &str, fields: &[Bounds]) {
    let keys: Vec<&str> = fields.iter().map(|field| field.0).collect();
    section(issues, root, name, &keys, |issues, map| {
        for (key, integer, low, high) in fields {
            if let Some(value) = map.get(*key) {
                issues.number(&format!("{name}.{key}"), value, *integer, *low, *high);
            }
        }
    });
}

fn schema(root: &Map<String, Value>) -> Vec<String> {
    let mut issues = Issues::default();
    let keys = [
        "version",
        "project",
        "docs_dir",
        "folders",
        "ignore",
        "git",
        "triage",
        "lifecycle",
        "authoring",
    ];
    let whole = Value::Object(root.clone());
    issues.object("", Some(&whole), &keys, |issues, _| {
        if root.get("version").and_then(Value::as_f64) != Some(1.0) {
            issues.add("version", "Invalid input: expected 1");
        }
        identity(issues, root.get("project"));
        if let Some(value) = root.get("docs_dir") {
            issues.text("docs_dir", Some(value), 1);
        }
        let kinds = FOLDERS.map(|(kind, _)| kind);
        section(issues, root, "folders", &kinds, |issues, map| {
            for kind in kinds {
                if let Some(value) = map.get(kind) {
                    issues.text(&format!("folders.{kind}"), Some(value), 1);
                }
            }
        });
        match root.get("ignore") {
            None => {}
            Some(Value::Array(list)) => {
                for (index, item) in list.iter().enumerate() {
                    issues.text(&format!("ignore.{index}"), Some(item), 1);
                }
            }
            Some(other) => issues.expected("ignore", "array", Some(other)),
        }
        settings(issues, root);
    });
    issues.0
}

/// `assertSafeRelativePath`.
fn relative(label: &str, path: &str) -> Result<(), String> {
    let wrong = if path.contains('\0') {
        "must not contain NUL bytes"
    } else if path.contains('\\') {
        "must use forward slashes"
    } else if path.starts_with('/') {
        "must be a relative path"
    } else if !safe_path(path) {
        "must not contain \".\" or \"..\" segments"
    } else {
        return Ok(());
    };
    Err(format!("{label}: {wrong}"))
}

fn folders(root: &Map<String, Value>) -> Result<BTreeMap<&'static str, String>, String> {
    let docs_dir = root
        .get("docs_dir")
        .and_then(Value::as_str)
        .unwrap_or("docs");
    relative("docs_dir", docs_dir)?;
    let given = root.get("folders");
    FOLDERS
        .iter()
        .map(|(kind, folder)| {
            let path = match given.and_then(|given| given[*kind].as_str()) {
                Some(path) => path.to_owned(),
                None => format!("{docs_dir}/{folder}"),
            };
            relative(&format!("folders.{kind}"), &path)?;
            if !path.starts_with(&format!("{docs_dir}/")) {
                return Err(format!(
                    "folders.{kind}: must be inside \"{docs_dir}\" (expected to start with \"{docs_dir}/\")"
                ));
            }
            Ok((*kind, path))
        })
        .collect()
}

/// # Errors
/// Why the file does not hold, without the `.prdm.yaml is invalid` around it.
pub(super) fn parse(source: &str) -> Result<ProjectFile, String> {
    if source.len() > MAX_BYTES {
        return Err(format!("file exceeds {MAX_BYTES} bytes"));
    }
    let Value::Object(root) = load(source)? else {
        return Err("root must be a mapping".to_owned());
    };
    if let Some(path) = secret_key(&Value::Object(root.clone()), "") {
        return Err(format!("\"{path}\" is not allowed; secrets belong in .env"));
    }
    if root.get("version").and_then(Value::as_f64) == Some(2.0) {
        return Err(".prdm.yaml has \"version: 2\" (a remote project), which requires a version of prdm that supports \"remote\" projects; upgrade the prdm CLI".to_owned());
    }
    let issues = schema(&root);
    if !issues.is_empty() {
        return Err(issues.join("; "));
    }
    let grandfathered = root
        .get("lifecycle")
        .and_then(|lifecycle| lifecycle["grandfathered"].as_array())
        .into_iter()
        .flatten()
        .map(|entry| json!({ "id": entry["id"], "hash": entry["hash"] }))
        .collect();
    Ok(ProjectFile {
        folders: folders(&root)?,
        grandfathered,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEAD: &str = "version: 1\nproject: { id: prj_0000000000000001, name: P }\n";

    #[test]
    fn takes_a_valid_file_however_it_is_written_and_says_what_is_wrong_with_another() {
        let file = parse(&format!("{HEAD}docs_dir: d\nignore: [\"!x\", \"a & b\"]\n")).unwrap();
        assert_eq!(file.folders["WO"], "d/work-orders");
        assert!(file.grandfathered.is_empty());
        let dated = "version: 1\nproject: { id: prj_0000000000000001, name: 2026-01-01 }\n";
        assert!(parse(dated).is_ok());
        for (bad, said) in [
            (
                "password: x",
                "\"password\" is not allowed; secrets belong in .env",
            ),
            (
                "git: null",
                "git: Invalid input: expected object, received null",
            ),
            (
                "git: { max_commits: 0 }",
                "git.max_commits: Too small: expected number to be >0",
            ),
            (
                "folders: { FR: other/fr }",
                "folders.FR: must be inside \"docs\" (expected to start with \"docs/\")",
            ),
            ("ignore: &a [x]", "YAML anchors and aliases are not allowed"),
            ("extra: 1", ": Unrecognized key: \"extra\""),
        ] {
            let error = parse(&format!("{HEAD}{bad}\n")).err().unwrap();
            assert_eq!(error, said, "{bad}");
        }
    }
}
