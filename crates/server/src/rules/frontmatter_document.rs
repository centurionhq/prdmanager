//! `parseDocument` of `parser/frontmatter.ts`: from the text of a file to its node and edges.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::frontmatter::read_frontmatter;
use super::frontmatter_hash::{content_hash, normalize_text};
use super::frontmatter_ids::kind_of_id;
use super::frontmatter_yaml::Yaml;
use super::validate_schema::parse_frontmatter;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphNode {
    pub id: String,
    /// `Feature`, `Blueprint`, `WorkOrder`, `Artifact` or `Feedback`.
    pub label: String,
    /// `MRD`, `PRD`, `FR`, `BC`, `SDD`, `ADR`, `WO`, `ART` or `FB`.
    pub kind: String,
    pub title: String,
    pub body: String,
    pub status: String,
    pub tags: Vec<String>,
    pub source_path: String,
    pub created_at: Option<String>,
    pub content_hash: String,
    pub props: Map<String, Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct GraphEdge {
    pub from: String,
    pub to: String,
    #[serde(rename = "type")]
    pub rel: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Actor {
    pub id: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Deprecation {
    pub field: String,
    pub replacement: String,
}

/// The one document type of the rules: what the parser makes and what lifecycle, work orders, drift,
/// metrics and triage read. It deserializes from the JSON of Node's `ParsedDoc`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ParsedDoc {
    pub node: GraphNode,
    pub edges: Vec<GraphEdge>,
    pub impacts_paths: Vec<String>,
    pub actor: Option<Actor>,
    pub frontmatter: Map<String, Value>,
    pub deprecations: Vec<Deprecation>,
}

impl ParsedDoc {
    /// A string of the frontmatter.
    #[must_use]
    pub fn text(&self, key: &str) -> Option<&str> {
        self.frontmatter.get(key).and_then(Value::as_str)
    }

    /// The strings of a list of the frontmatter.
    pub fn list<'a>(&'a self, key: &str) -> impl Iterator<Item = &'a str> {
        self.frontmatter
            .get(key)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
    }

    /// Whether the field of the frontmatter is `true`.
    #[must_use]
    pub fn flag(&self, key: &str) -> bool {
        self.frontmatter.get(key).and_then(Value::as_bool) == Some(true)
    }

    #[must_use]
    pub fn id(&self) -> &str {
        &self.node.id
    }

    #[must_use]
    pub fn kind(&self) -> &str {
        &self.node.kind
    }

    #[must_use]
    pub fn is_work_order(&self) -> bool {
        self.node.kind == "WO"
    }

    /// Whether this document has an edge of type `rel` towards `id`.
    #[must_use]
    pub fn points_to(&self, rel: &str, id: &str) -> bool {
        self.edges.iter().any(|e| e.rel == rel && e.to == id)
    }

    /// Whether this is a blueprint that architects `feature_id`.
    #[must_use]
    pub fn architects(&self, feature_id: &str) -> bool {
        self.node.label == "Blueprint" && self.points_to("ARCHITECTS", feature_id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ParseError {
    pub path: String,
    pub error: String,
}

/// `None` when the content is not a document: no frontmatter, or without a string `id` and `type`.
///
/// # Errors
/// When it is a document and it does not hold: bad YAML, or a frontmatter the schema refuses.
pub fn parse_document(content: &str, source_path: &str) -> Option<Result<ParsedDoc, ParseError>> {
    let failed = |error: String| {
        Some(Err(ParseError {
            path: source_path.to_string(),
            error,
        }))
    };
    let (data, body) = match read_frontmatter(content)? {
        Ok(read) => read,
        Err(error) => return failed(format!("invalid YAML frontmatter: {error}")),
    };
    let id = data.get("id")?.as_str()?;
    let kind = data.get("type")?.as_str()?;
    let Yaml::Map(entries) = &data else {
        return None;
    };

    let has = |key: &str| data.get(key).is_some();
    let aliasable = matches!(kind, "SDD" | "ADR" | "WO");
    if aliasable && has("governs") && has("impacts_paths") {
        return failed(format!(
            "{id}: cannot set both \"governs\" (deprecated) and \"impacts_paths\"; remove \"governs\""
        ));
    }
    let mut deprecations = Vec::new();
    if aliasable && has("governs") {
        deprecations.push(Deprecation {
            field: "governs".to_string(),
            replacement: "impacts_paths".to_string(),
        });
    }
    if kind == "WO" && data.get("status").and_then(Yaml::as_str) == Some("todo") {
        deprecations.push(Deprecation {
            field: "status: todo".to_string(),
            replacement: "status: pending".to_string(),
        });
    }

    let frontmatter = match parse_frontmatter(entries, kind) {
        Ok(frontmatter) => frontmatter,
        Err(issues) => return failed(issues),
    };
    let kind = kind_of_id(kind)?;
    if kind_of_id(id) != Some(kind) {
        return failed(format!("id prefix of {id} does not match type {kind}"));
    }
    let body = normalize_text(&body);
    Some(Ok(document(
        kind,
        frontmatter,
        body,
        source_path,
        deprecations,
    )))
}

fn document(
    kind: &'static str,
    frontmatter: Map<String, Value>,
    body: String,
    source_path: &str,
    deprecations: Vec<Deprecation>,
) -> ParsedDoc {
    let content_hash = content_hash(&frontmatter, &body);
    let mut doc = ParsedDoc {
        node: GraphNode {
            id: String::new(),
            label: String::new(),
            kind: kind.to_string(),
            title: String::new(),
            body,
            status: String::new(),
            tags: Vec::new(),
            source_path: source_path.to_string(),
            created_at: None,
            content_hash,
            props: Map::new(),
        },
        edges: Vec::new(),
        impacts_paths: Vec::new(),
        actor: None,
        frontmatter,
        deprecations,
    };
    let (label, default_status) = match kind {
        "SDD" | "ADR" => ("Blueprint", "active"),
        "WO" => ("WorkOrder", "pending"),
        "ART" => ("Artifact", "active"),
        "FB" => ("Feedback", "new"),
        _ => ("Feature", "draft"),
    };
    let owned = |value: Option<&str>| value.unwrap_or_default().to_string();
    doc.node.label = label.to_string();
    doc.node.id = owned(doc.text("id"));
    doc.node.title = owned(doc.text("title"));
    doc.node.status = owned(doc.text("status").or(Some(default_status)));
    doc.node.tags = doc.list("tags").map(str::to_string).collect();
    doc.node.created_at = doc.text("created_at").map(str::to_string);
    doc.node.props = extra_props(&doc);
    doc.edges = edges_of(&doc);
    if matches!(kind, "SDD" | "ADR" | "WO") {
        doc.impacts_paths = doc.list("impacts_paths").map(str::to_string).collect();
    }
    if kind == "WO" {
        doc.actor = doc.text("assigned_to").map(|assignee| Actor {
            id: assignee.to_string(),
            kind: if assignee.starts_with("agent:") {
                "ai_agent"
            } else {
                "developer"
            }
            .to_string(),
        });
    }
    doc
}

fn unique<'a>(ids: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = std::collections::HashSet::new();
    ids.filter(|id| seen.insert(*id)).collect()
}

/// An FB or ART also yields the reverse `JUSTIFIED_BY` of the features it points at.
fn edges_of(doc: &ParsedDoc) -> Vec<GraphEdge> {
    let id = doc.node.id.as_str();
    let to = |ids: Vec<&str>, rel: &str| {
        ids.into_iter()
            .map(|to| GraphEdge {
                from: id.to_string(),
                to: to.to_string(),
                rel: String::from(rel),
            })
            .collect::<Vec<_>>()
    };
    let with_reverse = |key: &str, rel| {
        let targets = unique(doc.list(key));
        let reverse = targets.iter().map(|from| GraphEdge {
            from: (*from).to_string(),
            to: id.to_string(),
            rel: "JUSTIFIED_BY".to_string(),
        });
        let reverse: Vec<_> = reverse.collect();
        let mut edges = to(targets, rel);
        edges.extend(reverse);
        edges
    };
    match doc.node.kind.as_str() {
        "MRD" | "PRD" | "FR" => {
            let parents = doc.list("implements").chain(doc.list("evolves_from"));
            let mut edges = to(unique(parents), "EVOLVES_FROM");
            edges.extend(to(unique(doc.list("justified_by")), "JUSTIFIED_BY"));
            edges
        }
        "SDD" | "ADR" => to(unique(doc.list("architects")), "ARCHITECTS"),
        "WO" => to(unique(doc.list("implements")), "IMPLEMENTS"),
        "ART" => with_reverse("provides_context_for", "PROVIDES_CONTEXT_FOR"),
        "FB" => with_reverse("informs", "INFORMS"),
        _ => to(unique(doc.list("justified_by")), "JUSTIFIED_BY"),
    }
}

/// The properties of the node beyond the common ones: each with its value when it is absent.
fn extra_props(doc: &ParsedDoc) -> Map<String, Value> {
    let get = |key: &str, absent: Value| {
        let value = doc.frontmatter.get(key).cloned().unwrap_or(absent);
        (key.to_string(), value)
    };
    let null = |key| get(key, Value::Null);
    let empty = |key| get(key, json!([]));
    let off = |key| get(key, Value::Bool(false));
    match doc.node.kind.as_str() {
        "MRD" | "PRD" | "FR" | "BC" => Map::from_iter([
            empty("justified_by"),
            null("closed_at"),
            null("closed_by"),
            null("close_reason"),
            off("closed_forced"),
        ]),
        "SDD" | "ADR" => Map::from_iter([empty("impacts_paths")]),
        "WO" => Map::from_iter([
            null("assigned_to"),
            null("claimed_at"),
            null("completed_at"),
            empty("resolved_by"),
            null("commit_evidence"),
            empty("impacts_paths"),
            null("source_task"),
            null("archived_at"),
            null("archived_by"),
            null("archive_category"),
            null("archive_reason"),
        ]),
        "ART" => Map::from_iter([null("source"), off("root")]),
        _ => Map::from_iter([
            null("source"),
            null("customer"),
            off("root"),
            null("closed_at"),
            null("closed_by"),
            null("close_reason"),
            empty("resolved_by"),
        ]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_case_as_node_does() {
        let cases: Value = serde_json::from_str(include_str!("../../shared/cases.json")).unwrap();
        for case in cases["parse"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let content = case["content"].as_str().unwrap();
            let expected = &case["result"];
            match parse_document(content, &format!("docs/{name}.md")) {
                None => assert!(expected.is_null(), "{name}"),
                Some(Ok(doc)) => assert_eq!(json!({"ok": true, "doc": doc}), *expected, "{name}"),
                Some(Err(failure)) => {
                    let error = expected["error"].as_str().unwrap();
                    // The wording of a YAML error is that of each library.
                    if error.starts_with("invalid YAML frontmatter: ") {
                        assert!(
                            failure.error.starts_with("invalid YAML frontmatter: "),
                            "{name}"
                        );
                    } else {
                        assert_eq!(failure.error, error, "{name}");
                    }
                    assert_eq!(failure.path, expected["path"], "{name}");
                }
            }
        }
    }
}
