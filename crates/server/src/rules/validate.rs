//! `validateDocument` of `authoring/validate-document.ts`: a document that has its real id, before it
//! is saved or published. Pure.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::frontmatter_document::{parse_document, ParsedDoc};
use super::frontmatter_render::render_document;
use super::validate_forbidden::{forbidden_field_issues, injection_issues};
use super::validate_issue::{Severity, ValidationIssue};
use super::validate_lifecycle::{check_lifecycle, DriftIssue, GrandfatheredDoc};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Edit,
    Publish,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateDocumentInput {
    pub kind: String,
    pub title: String,
    pub fields: Option<Map<String, Value>>,
    pub body: String,
    pub id: String,
    pub mode: Mode,
    /// Hash of the content the edit started from, and of the content there is now.
    pub base_hash: Option<String>,
    pub current_raw_hash: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct ValidationContext<'a> {
    /// The published documents of the project.
    pub docs: &'a [ParsedDoc],
    /// Every id there is, published or not.
    pub ids: &'a [String],
    pub grandfathered: &'a [GrandfatheredDoc],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationOutcome {
    pub issues: Vec<ValidationIssue>,
    pub rendered: String,
    pub target_path: Option<String>,
    pub clean_fields: Map<String, Value>,
    pub internal_id: String,
}

fn allowed_targets(rel: &str) -> &'static [&'static str] {
    match rel {
        "IMPLEMENTS" => &["Blueprint"],
        "JUSTIFIED_BY" => &["Feedback", "Artifact", "Feature"],
        _ => &["Feature"],
    }
}

fn link_issues(
    doc: &ParsedDoc,
    overlaid: &[&ParsedDoc],
    severity: Severity,
) -> Vec<ValidationIssue> {
    let by_id: HashMap<&str, &ParsedDoc> =
        overlaid.iter().map(|d| (d.node.id.as_str(), *d)).collect();
    let issue = |code, rel: &str, message| ValidationIssue {
        severity,
        ..ValidationIssue::error(code, message).on(rel)
    };
    doc.edges
        .iter()
        .filter_map(|edge| {
            let (rel, to) = (edge.rel, &edge.to);
            let Some(target) = by_id.get(to.as_str()) else {
                let message = format!("{rel} links to missing {to}");
                return Some(issue("broken_link", rel, message));
            };
            let label = target.node.label;
            let allowed = allowed_targets(rel);
            (!allowed.contains(&label)).then(|| {
                let expected = allowed.join(" or ");
                let message = format!("{rel} must target a {expected}, got {label} ({to})");
                issue("invalid_link_target", rel, message)
            })
        })
        .collect()
}

/// The violations the document brings, on any document, plus its own when it is being published.
fn new_lifecycle_issues(
    before: &[&ParsedDoc],
    after: &[&ParsedDoc],
    input: &ValidateDocumentInput,
    grandfathered: &[GrandfatheredDoc],
) -> Vec<DriftIssue> {
    let publishing = input.mode == Mode::Publish;
    let key = |issue: &DriftIssue| {
        (
            issue.node_id.clone(),
            issue.severity == Severity::Error,
            issue.message.clone(),
        )
    };
    let known: HashSet<_> = check_lifecycle(before, grandfathered, publishing)
        .iter()
        .map(key)
        .collect();
    let mut issues = check_lifecycle(after, grandfathered, publishing);
    issues
        .retain(|issue| (publishing && issue.node_id == input.id) || !known.contains(&key(issue)));
    issues
}

/// One `forbidden_field` issue per field: the check before and after rendering say it twice.
fn without_repeats(issues: Vec<ValidationIssue>) -> Vec<ValidationIssue> {
    let mut seen = HashSet::new();
    issues
        .into_iter()
        .filter(|i| i.code != "forbidden_field" || seen.insert(i.field.clone()))
        .collect()
}

/// Forbidden fields, schema, staleness, links and lifecycle. A broken link only warns while editing.
///
/// # Errors
/// When a field name is not a plain identifier.
pub fn validate_document(
    input: &ValidateDocumentInput,
    ctx: &ValidationContext<'_>,
) -> Result<ValidationOutcome, String> {
    let mut issues = input
        .fields
        .as_ref()
        .map_or_else(Vec::new, forbidden_field_issues);
    let mut clean_fields = input.fields.clone().unwrap_or_default();
    for (key, value) in [
        ("id", &input.id),
        ("type", &input.kind),
        ("title", &input.title),
    ] {
        clean_fields.insert(key.to_string(), Value::from(value.as_str()));
    }

    let current = ctx.docs.iter().find(|d| d.node.id == input.id);
    let exists = current.is_some() || ctx.ids.contains(&input.id);
    let target_path = current.map(|d| d.node.source_path.clone());
    let rendered = render_document(&clean_fields, &input.body)?;
    let source_path = target_path
        .clone()
        .unwrap_or_else(|| format!("__document__/{}.md", input.id));
    let outcome = |issues, rendered, clean_fields| ValidationOutcome {
        issues,
        rendered,
        target_path: target_path.clone(),
        clean_fields,
        internal_id: input.id.clone(),
    };

    let parsed = match parse_document(&rendered, &source_path) {
        Some(Ok(parsed)) => parsed,
        failed => {
            let message = failed.and_then(Result::err).map_or_else(
                || "document content has no valid id/type frontmatter".to_string(),
                |failure| failure.error,
            );
            issues.push(ValidationIssue::error("schema", message));
            return Ok(outcome(issues, rendered, clean_fields));
        }
    };

    let stale = input
        .base_hash
        .as_ref()
        .is_some_and(|base| input.current_raw_hash.as_ref() != Some(base));
    let id = &input.id;
    if !exists {
        let message = format!("{id} no longer exists");
        issues.push(ValidationIssue::error("stale_base", message));
    } else if stale {
        let message = format!("{id} changed since this edit was opened; discard and re-open it");
        issues.push(ValidationIssue::error("stale_base", message));
    }
    issues.extend(injection_issues(
        &parsed.frontmatter,
        current.map(|d| &d.frontmatter),
    ));

    let before: Vec<&ParsedDoc> = ctx.docs.iter().collect();
    let mut overlaid: Vec<&ParsedDoc> = ctx.docs.iter().filter(|d| d.node.id != *id).collect();
    overlaid.push(&parsed);
    let severity = match input.mode {
        Mode::Publish => Severity::Error,
        Mode::Edit => Severity::Warning,
    };
    issues.extend(link_issues(&parsed, &overlaid, severity));
    let lifecycle = new_lifecycle_issues(&before, &overlaid, input, ctx.grandfathered);
    issues.extend(lifecycle.into_iter().map(|issue| ValidationIssue {
        severity: issue.severity,
        ..ValidationIssue::error("lifecycle", issue.message)
    }));

    Ok(outcome(without_repeats(issues), rendered, clean_fields))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_every_case_as_node_does() {
        let cases: Value = serde_json::from_str(include_str!("../../shared/cases.json")).unwrap();
        let docs: Vec<ParsedDoc> = cases["corpus"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(id, content)| {
                let path = format!("docs/{id}.md");
                parse_document(content.as_str().unwrap(), &path)
                    .unwrap()
                    .unwrap()
            })
            .collect();
        let ids: Vec<String> = docs.iter().map(|d| d.node.id.clone()).collect();
        let ctx = ValidationContext {
            docs: &docs,
            ids: &ids,
            grandfathered: &[],
        };
        for case in cases["validate"].as_array().unwrap() {
            let input = serde_json::from_value(case["input"].clone()).unwrap();
            let outcome = validate_document(&input, &ctx).unwrap();
            let name = &case["name"];
            assert_eq!(json!(outcome.issues), case["issues"], "{name}");
            assert_eq!(outcome.rendered, case["rendered"], "{name}");
            assert_eq!(json!(outcome.clean_fields), case["cleanFields"], "{name}");
        }
    }
}
