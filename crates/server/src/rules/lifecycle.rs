//! The lifecycle invariants over a project's documents (`lifecycle/check.ts`). Pure: no database and no
//! clock. The documents come already parsed, in the shape `ParsedDoc` has in Node.
//!
//! The patterns spell out what `\s`, `.` and `/i` mean in JavaScript, which is not what they mean here.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::drift::{Issue, IssueKind};
use super::frontmatter_document::ParsedDoc;
use super::frontmatter_hash::{js_regex, section, tasks_section};
use super::frontmatter_js::{is_js_space, js_trim};
use super::validate_issue::Severity;
use super::validate_sections::{missing_sections, missing_sections_message};

/// A document from before these rules, exempt while its content hash stays the same.
#[derive(Debug, Clone, Deserialize)]
pub struct Grandfathered {
    pub id: String,
    pub hash: String,
}

/// `Publish` turns the section rules into errors; `Edit` only warns.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Edit,
    Publish,
}

static CHECKLIST_LINE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^[-*][{s}]*\[[ xX]\]"));
static NEXT_HEADING_LINE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"^##[{s}]+[^\x{2028}\x{2029}]+"));
static PASSAGE_HEADING: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"(?m)^##[{s}]+(?i-u:Excepci)(?i:ó)(?i-u:n de pasaje)[{s}]*$"));

/// The declared passage exception of a Feature Request (R3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PassageException {
    pub kind: &'static str,
    pub severity: &'static str,
    pub node_id: String,
    pub reason: String,
    pub message: String,
}

#[must_use]
pub fn passage_exception(doc: &ParsedDoc) -> Option<PassageException> {
    if doc.kind() != "FR" {
        return None;
    }
    let (_, text, _) = section(&doc.node.body, &PASSAGE_HEADING)?;
    let line = text
        .split('\n')
        .map(js_trim)
        .find(|line| !line.is_empty())?;
    let unlisted = line
        .strip_prefix(['-', '*'])
        .filter(|rest| rest.starts_with(is_js_space))
        .map_or(line, |rest| rest.trim_start_matches(is_js_space));
    let unquoted = unlisted
        .strip_prefix('>')
        .map_or(unlisted, |rest| rest.trim_start_matches(is_js_space));
    let reason = js_trim(unquoted).to_owned();
    if reason.is_empty() {
        return None;
    }
    Some(PassageException {
        kind: "passage_exception",
        severity: "info",
        node_id: doc.node.id.clone(),
        message: format!(
            "{} declares a passage exception (R3): \"{reason}\"",
            doc.node.id
        ),
        reason,
    })
}

#[must_use]
pub fn passage_exceptions(docs: &[ParsedDoc]) -> Vec<PassageException> {
    docs.iter().filter_map(passage_exception).collect()
}

fn blueprints_of<'a>(docs: &'a [ParsedDoc], features: &HashSet<&str>) -> HashSet<&'a str> {
    docs.iter()
        .filter(|d| d.node.label == "Blueprint")
        .filter(|d| {
            d.edges
                .iter()
                .any(|e| e.rel == "ARCHITECTS" && features.contains(e.to.as_str()))
        })
        .map(|d| d.node.id.as_str())
        .collect()
}

/// Every work order of the features, in any state, by id.
pub(crate) fn work_orders_of<'a>(
    features: &HashSet<&str>,
    docs: &'a [ParsedDoc],
) -> Vec<&'a ParsedDoc> {
    let blueprints = blueprints_of(docs, features);
    let mut found: Vec<&ParsedDoc> = docs
        .iter()
        .filter(|d| d.kind() == "WO" && d.list("implements").any(|id| blueprints.contains(id)))
        .collect();
    found.sort_by(|a, b| a.node.id.cmp(&b.node.id));
    found
}

/// The `done` work orders, with a commit, that delivered work for any of the features.
pub(crate) fn delivered_work_orders_of<'a>(
    features: &HashSet<&str>,
    docs: &'a [ParsedDoc],
) -> Vec<&'a ParsedDoc> {
    let mut found = work_orders_of(features, docs);
    found.retain(|d| d.text("status") == Some("done") && d.list("resolved_by").next().is_some());
    found
}

fn issue(doc: &ParsedDoc, severity: Severity, message: String) -> Issue {
    Issue::new(
        IssueKind::LifecycleViolation,
        severity,
        &doc.node.id,
        message,
    )
}

fn error(doc: &ParsedDoc, message: String) -> Issue {
    issue(doc, Severity::Error, message)
}

fn warning(doc: &ParsedDoc, message: String) -> Issue {
    issue(doc, Severity::Warning, message)
}

fn is_approved(doc: &ParsedDoc) -> bool {
    matches!(doc.node.status.as_str(), "approved" | "closed")
}

fn lists(doc: &ParsedDoc, field: &str, id: &str) -> bool {
    doc.list(field).any(|item| item == id)
}

fn is_feature_kind(kind: &str) -> bool {
    matches!(kind, "MRD" | "PRD" | "FR" | "BC")
}

/// Regla `feedback_resolved_pending_close`: an open Feedback whose lineage already delivered work.
#[must_use]
pub fn feedback_resolved_pending_close(doc: &ParsedDoc, docs: &[ParsedDoc]) -> Option<Issue> {
    let status = doc.text("status")?;
    if status != "new" && status != "triaged" {
        return None;
    }
    let id = doc.node.id.as_str();
    let mut features: HashSet<&str> = doc.list("informs").collect();
    features.extend(
        docs.iter()
            .filter(|d| is_feature_kind(d.kind()) && d.node.label == "Feature")
            .filter(|d| lists(d, "justified_by", id))
            .map(|d| d.node.id.as_str()),
    );
    let delivered = delivered_work_orders_of(&features, docs);
    let first = delivered.first()?;
    Some(warning(
        doc,
        format!(
            "{id} is linked to delivered work ({}) but is still \"{status}\": close it with a reason",
            first.node.id
        ),
    ))
}

fn has_terminal_outcome(doc: &ParsedDoc) -> bool {
    let filled = |field| doc.text(field).is_some_and(|value| !value.is_empty());
    match doc.text("status") {
        Some("closed") => filled("close_reason") && doc.text("closed_by").is_some(),
        Some("duplicate") => doc.text("duplicate_of").is_some(),
        Some("dismissed") => filled("dismiss_reason"),
        _ => false,
    }
}

fn check_feedback(doc: &ParsedDoc, docs: &[ParsedDoc]) -> Vec<Issue> {
    let id = doc.node.id.as_str();
    let cited = || {
        docs.iter()
            .any(|d| is_feature_kind(d.kind()) && lists(d, "justified_by", id))
    };
    let linked = doc.list("informs").next().is_some() || doc.flag("root");
    let mut issues = Vec::new();
    if !linked && !cited() && !has_terminal_outcome(doc) {
        issues.push(if doc.text("status") == Some("new") {
            warning(doc, format!("{id} is still untriaged: link it via \"informs\", mark \"root: true\", get cited in a \"justified_by\", close it with a \"close_reason\", or mark it a duplicate via \"duplicate_of\" before it can justify a feature"))
        } else {
            error(doc, format!("{id} must link to a feature via \"informs\" (or: mark \"root: true\", get cited in a \"justified_by\", close it with a \"close_reason\", or mark it a duplicate via \"duplicate_of\")"))
        });
    }
    issues.extend(feedback_resolved_pending_close(doc, docs));
    issues
}

fn check_artifact(doc: &ParsedDoc) -> Vec<Issue> {
    if doc.list("provides_context_for").next().is_some() || doc.flag("root") {
        return Vec::new();
    }
    let message = format!(
        "{} must link to a feature via \"provides_context_for\" (or be marked \"root: true\")",
        doc.node.id
    );
    vec![error(doc, message)]
}

/// Justified by its own `justified_by`, or by a Feedback or Artifact that points back to it.
pub(crate) fn has_justification(doc: &ParsedDoc, docs: &[ParsedDoc]) -> bool {
    let id = doc.node.id.as_str();
    doc.list("justified_by").next().is_some()
        || docs.iter().any(|d| match d.kind() {
            "FB" => lists(d, "informs", id),
            "ART" => lists(d, "provides_context_for", id),
            _ => false,
        })
}

pub(crate) type ById<'a> = HashMap<&'a str, &'a ParsedDoc>;

pub(crate) fn by_id(docs: &[ParsedDoc]) -> ById<'_> {
    docs.iter().map(|d| (d.node.id.as_str(), d)).collect()
}

/// The first document of `kind` that `justified_by` resolves to.
pub(crate) fn justifying<'a>(
    doc: &ParsedDoc,
    kind: &str,
    by_id: &ById<'a>,
) -> Option<&'a ParsedDoc> {
    doc.list("justified_by")
        .filter_map(|id| by_id.get(id).copied())
        .find(|candidate| candidate.kind() == kind)
}

fn no_justification(doc: &ParsedDoc) -> Issue {
    let message = format!(
        "{} has no justification: link an existing Feedback or Artifact via \"justified_by\" (or have one point back to it via \"informs\"/\"provides_context_for\")",
        doc.node.id
    );
    error(doc, message)
}

/// PRD and FR are justified by an approved BC; an FR also declares its approved PRD (R3).
fn check_business_case_gate(
    doc: &ParsedDoc,
    docs: &[ParsedDoc],
    by_id: &ById,
    mode: Mode,
) -> Option<Issue> {
    let id = &doc.node.id;
    let Some(bc) = justifying(doc, "BC", by_id) else {
        return Some(error(
            doc,
            if has_justification(doc, docs) {
                format!("{id} is justified, but not by a BC (Caso de Negocio): link one via \"justified_by\"")
            } else {
                format!("{id} needs a \"justified_by\" link to an approved (or closed) BC (Caso de Negocio) before it can generate work orders")
            },
        ));
    };
    if !is_approved(bc) {
        let message = format!(
            "{id}'s business case {} is not yet \"approved\"/\"closed\" (currently \"{}\")",
            bc.node.id, bc.node.status
        );
        return Some(error(doc, message));
    }
    if doc.kind() != "FR" {
        return None;
    }
    let severity = section_severity(mode);
    let Some(prd) = justifying(doc, "PRD", by_id) else {
        if passage_exception(doc).is_some() {
            return None;
        }
        let message = format!("{id} is justified, but not by a PRD: link one via \"justified_by\" (or declare \"## Excepción de pasaje\" when its whole scope is a single change)");
        return Some(issue(doc, severity, message));
    };
    (!is_approved(prd)).then(|| {
        let message = format!(
            "{id}'s PRD {} is not yet \"approved\"/\"closed\" (currently \"{}\")",
            prd.node.id, prd.node.status
        );
        issue(doc, severity, message)
    })
}

fn section_severity(mode: Mode) -> Severity {
    match mode {
        Mode::Publish => Severity::Error,
        Mode::Edit => Severity::Warning,
    }
}

fn missing_sections_of(doc: &ParsedDoc) -> Option<String> {
    let missing = missing_sections(doc.kind(), &doc.node.body);
    (!missing.is_empty()).then(|| missing_sections_message(&doc.node.id, &missing))
}

const ACCEPTANCE_HEADING: &str = "## Criterio de aceptación";

fn has_acceptance_item(body: &str) -> bool {
    let mut lines = body.split('\n').map(js_trim);
    lines.any(|line| line == ACCEPTANCE_HEADING)
        && lines
            .take_while(|line| !NEXT_HEADING_LINE.is_match(line))
            .any(|line| CHECKLIST_LINE.is_match(line))
}

fn check_feature_body(doc: &ParsedDoc, severity: Severity) -> Option<Issue> {
    if let Some(message) = missing_sections_of(doc) {
        return Some(issue(doc, severity, message));
    }
    (doc.kind() == "FR" && !has_acceptance_item(&doc.node.body)).then(|| {
        let message = format!(
            "{} needs at least one verifiable item (a \"- [ ]\" or \"- [x]\" line) under \"{ACCEPTANCE_HEADING}\"",
            doc.node.id
        );
        issue(doc, severity, message)
    })
}

pub(crate) fn is_architected(docs: &[ParsedDoc], id: &str) -> bool {
    docs.iter()
        .any(|d| d.node.label == "Blueprint" && d.points_to("ARCHITECTS", id))
}

/// R4: an approved PRD or FR needs a blueprint that architects it.
fn check_feature_design(doc: &ParsedDoc, docs: &[ParsedDoc]) -> Option<Issue> {
    if !is_approved(doc) || is_architected(docs, &doc.node.id) {
        return None;
    }
    let message = format!(
        "{} is approved but has no blueprint architecting it: it needs a design (SDD/ADR) that declares it in \"architects\" before it can reach planning",
        doc.node.id
    );
    Some(Issue {
        kind: IssueKind::FeatureWithoutBlueprint,
        ..warning(doc, message)
    })
}

fn check_feature(doc: &ParsedDoc, docs: &[ParsedDoc], by_id: &ById, mode: Mode) -> Vec<Issue> {
    if doc.kind() == "MRD" {
        return if has_justification(doc, docs) {
            Vec::new()
        } else {
            vec![no_justification(doc)]
        };
    }
    [
        check_business_case_gate(doc, docs, by_id, mode),
        check_feature_body(doc, section_severity(mode)),
        check_feature_design(doc, docs),
    ]
    .into_iter()
    .flatten()
    .collect()
}

fn check_business_case(doc: &ParsedDoc, docs: &[ParsedDoc]) -> Vec<Issue> {
    let justification = (!has_justification(doc, docs)).then(|| no_justification(doc));
    let sections = missing_sections_of(doc).map(|message| error(doc, message));
    justification.into_iter().chain(sections).collect()
}

fn has_tasks_checklist(body: &str) -> bool {
    tasks_section(body).is_some_and(|tasks| {
        tasks
            .split('\n')
            .any(|line| CHECKLIST_LINE.is_match(js_trim(line)))
    })
}

fn check_blueprint(doc: &ParsedDoc, by_id: &ById) -> Vec<Issue> {
    let id = &doc.node.id;
    let mut issues = Vec::new();
    if doc.list("architects").next().is_none() {
        issues.push(Issue {
            kind: IssueKind::BlueprintWithoutFeature,
            ..error(doc, format!("{id} needs a non-empty \"architects\": a blueprint must say which PRD/FR it designs"))
        });
    }
    if doc.list("impacts_paths").next().is_none() {
        issues.push(error(doc, format!("{id} needs a non-empty \"impacts_paths\": a blueprint must declare the code it governs")));
    }
    if !has_tasks_checklist(&doc.node.body) {
        issues.push(error(doc, format!("{id} needs a \"## Tareas\"/\"## Tasks\" checklist with at least one item before work orders can be generated from it")));
    }
    let unapproved: Vec<&str> = doc
        .list("architects")
        .filter(|feature| {
            by_id
                .get(feature)
                .is_some_and(|f| f.node.label == "Feature" && !is_approved(f))
        })
        .collect();
    if !unapproved.is_empty() {
        let message = format!(
            "{id} (design_before_approval) architects {}, which is not yet \"approved\"/\"closed\"",
            unapproved.join(", ")
        );
        issues.push(warning(doc, message));
    }
    issues
}

fn check_work_order(doc: &ParsedDoc) -> Vec<Issue> {
    if doc.text("source_task").is_some_and(|task| !task.is_empty()) {
        return Vec::new();
    }
    let message = format!(
        "{} has no \"source_task\": work orders must come from `prdm wo generate` against a blueprint checklist",
        doc.node.id
    );
    vec![error(doc, message)]
}

/// The lifecycle invariants of every document, in document order.
#[must_use]
pub fn check_lifecycle(
    docs: &[ParsedDoc],
    grandfathered: &[Grandfathered],
    mode: Mode,
) -> Vec<Issue> {
    let by_id = by_id(docs);
    let mut issues = Vec::new();
    for doc in docs {
        if let Some(entry) = grandfathered.iter().find(|g| g.id == doc.node.id) {
            if entry.hash == doc.node.content_hash {
                continue;
            }
            let message = format!(
                "{} grandfathering lapsed (its content changed since it was exempted); lifecycle rules now apply",
                doc.node.id
            );
            issues.push(warning(doc, message));
        }
        issues.extend(match doc.kind() {
            "FB" => check_feedback(doc, docs),
            "ART" => check_artifact(doc),
            "MRD" | "PRD" | "FR" => check_feature(doc, docs, &by_id, mode),
            "SDD" | "ADR" => check_blueprint(doc, &by_id),
            "WO" => check_work_order(doc),
            "BC" => check_business_case(doc, docs),
            _ => Vec::new(),
        });
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_heading_at_the_first_column_declares_an_exception() {
        let mut doc = ParsedDoc::default();
        doc.node.kind = "FR".to_owned();
        doc.node.body = "  ## Excepción de pasaje\nmotivo".to_owned();
        assert_eq!(passage_exception(&doc), None);
        doc.node.body = "## Excepción de pasaje\n\n- motivo".to_owned();
        assert_eq!(passage_exception(&doc).unwrap().reason, "motivo");
    }
}
