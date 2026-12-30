//! `checkLifecycle` of `lifecycle/check.ts`: the invariants of the lineage over a project's documents.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::frontmatter_document::ParsedDoc;
use super::frontmatter_hash::{js_regex, section, tasks_section};
use super::frontmatter_js::{is_js_space, js_trim};
use super::validate_issue::Severity;
use super::validate_sections::{missing_sections, missing_sections_message};

const ACCEPTANCE_HEADING: &str = "## Criterio de aceptación";

static CHECKLIST_LINE: LazyLock<Regex> = LazyLock::new(|| js_regex(r"^[-*][{s}]*\[[ xX]\]"));
static NEXT_HEADING_LINE: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"^##[{s}]+[^\x{2028}\x{2029}]+"));
static EXCEPTION_HEADING: LazyLock<Regex> =
    LazyLock::new(|| js_regex(r"(?m)^##[{s}]+(?i:Excepción de pasaje)[{s}]*$"));

/// A document exempt from the rules while its content hash stays.
#[derive(Debug, Clone, Deserialize)]
pub struct GrandfatheredDoc {
    pub id: String,
    pub hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriftIssue {
    pub kind: &'static str,
    pub severity: Severity,
    pub node_id: String,
    pub message: String,
}

fn violation(doc: &ParsedDoc, severity: Severity, message: String) -> DriftIssue {
    DriftIssue {
        kind: "lifecycle_violation",
        severity,
        node_id: doc.node.id.clone(),
        message,
    }
}

fn is_feature_kind(doc: &ParsedDoc) -> bool {
    matches!(doc.node.kind, "MRD" | "PRD" | "FR" | "BC")
}

fn is_accepted(doc: &ParsedDoc) -> bool {
    doc.node.status == "approved" || doc.node.status == "closed"
}

fn filled(doc: &ParsedDoc, key: &str) -> bool {
    doc.text(key).is_some_and(|text| !text.is_empty())
}

fn flag(doc: &ParsedDoc, key: &str) -> bool {
    doc.frontmatter.get(key).and_then(Value::as_bool) == Some(true)
}

fn cites(doc: &ParsedDoc, key: &str, id: &str) -> bool {
    doc.list(key).any(|cited| cited == id)
}

struct Project<'a> {
    docs: &'a [&'a ParsedDoc],
    by_id: HashMap<&'a str, &'a ParsedDoc>,
    publishing: bool,
}

/// The reason an FR gives under `## Excepción de pasaje`: the only way to go without a PRD.
#[must_use]
pub fn passage_exception(doc: &ParsedDoc) -> Option<&str> {
    if doc.node.kind != "FR" {
        return None;
    }
    let (_, text, _) = section(&doc.node.body, &EXCEPTION_HEADING)?;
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
    Some(js_trim(unquoted)).filter(|reason| !reason.is_empty())
}

impl<'a> Project<'a> {
    fn architected(&self, feature: &str) -> bool {
        self.docs.iter().any(|d| {
            d.node.label == "Blueprint"
                && d.edges
                    .iter()
                    .any(|e| e.rel == "ARCHITECTS" && e.to == feature)
        })
    }

    /// The done work order with the lowest id among those that delivered for these features.
    fn delivered(&self, features: &HashSet<&str>) -> Option<&'a str> {
        let blueprints: HashSet<&str> = self
            .docs
            .iter()
            .filter(|d| d.node.label == "Blueprint")
            .filter(|d| {
                d.edges
                    .iter()
                    .any(|e| e.rel == "ARCHITECTS" && features.contains(e.to.as_str()))
            })
            .map(|d| d.node.id.as_str())
            .collect();
        self.docs
            .iter()
            .filter(|d| {
                d.node.kind == "WO"
                    && d.text("status") == Some("done")
                    && d.list("resolved_by").next().is_some()
                    && d.list("implements").any(|id| blueprints.contains(id))
            })
            .map(|d| d.node.id.as_str())
            .min()
    }

    fn feedback(&self, doc: &ParsedDoc) -> Vec<DriftIssue> {
        let mut issues = self.feedback_links(doc);
        let status = doc.text("status").unwrap_or_default();
        if status == "new" || status == "triaged" {
            let id = doc.node.id.as_str();
            let citing = self.docs.iter().filter(|d| {
                is_feature_kind(d) && d.node.label == "Feature" && cites(d, "justified_by", id)
            });
            let features = doc
                .list("informs")
                .chain(citing.map(|d| d.node.id.as_str()))
                .collect();
            if let Some(work_order) = self.delivered(&features) {
                issues.push(violation(
                    doc,
                    Severity::Warning,
                    format!("{id} is linked to delivered work ({work_order}) but is still \"{status}\": close it with a reason"),
                ));
            }
        }
        issues
    }

    fn feedback_links(&self, doc: &ParsedDoc) -> Vec<DriftIssue> {
        let id = &doc.node.id;
        let status = doc.text("status");
        let resolved = match status {
            Some("closed") => filled(doc, "close_reason") && doc.text("closed_by").is_some(),
            Some("duplicate") => doc.text("duplicate_of").is_some(),
            Some("dismissed") => filled(doc, "dismiss_reason"),
            _ => false,
        };
        let cited = self
            .docs
            .iter()
            .any(|d| is_feature_kind(d) && cites(d, "justified_by", id));
        if doc.list("informs").next().is_some() || flag(doc, "root") || cited || resolved {
            return Vec::new();
        }
        vec![if status == Some("new") {
            violation(doc, Severity::Warning, format!("{id} is still untriaged: link it via \"informs\", mark \"root: true\", get cited in a \"justified_by\", close it with a \"close_reason\", or mark it a duplicate via \"duplicate_of\" before it can justify a feature"))
        } else {
            violation(doc, Severity::Error, format!("{id} must link to a feature via \"informs\" (or: mark \"root: true\", get cited in a \"justified_by\", close it with a \"close_reason\", or mark it a duplicate via \"duplicate_of\")"))
        }]
    }

    fn artifact(doc: &ParsedDoc) -> Vec<DriftIssue> {
        if doc.list("provides_context_for").next().is_some() || flag(doc, "root") {
            return Vec::new();
        }
        let id = &doc.node.id;
        vec![violation(doc, Severity::Error, format!("{id} must link to a feature via \"provides_context_for\" (or be marked \"root: true\")"))]
    }

    fn justified(&self, doc: &ParsedDoc) -> bool {
        let id = doc.node.id.as_str();
        doc.list("justified_by").next().is_some()
            || self.docs.iter().any(|d| match d.node.kind {
                "FB" => cites(d, "informs", id),
                "ART" => cites(d, "provides_context_for", id),
                _ => false,
            })
    }

    fn unjustified(doc: &ParsedDoc) -> DriftIssue {
        let id = &doc.node.id;
        violation(doc, Severity::Error, format!("{id} has no justification: link an existing Feedback or Artifact via \"justified_by\" (or have one point back to it via \"informs\"/\"provides_context_for\")"))
    }

    /// The first document of a kind among those it is justified by.
    fn justifier(&self, doc: &ParsedDoc, kind: &str) -> Option<&'a ParsedDoc> {
        doc.list("justified_by")
            .filter_map(|id| self.by_id.get(id).copied())
            .find(|d| d.node.kind == kind)
    }

    /// A PRD or FR needs an accepted business case; an FR also its accepted PRD.
    fn business_case(&self, doc: &ParsedDoc) -> Option<DriftIssue> {
        let id = &doc.node.id;
        let error = |message| Some(violation(doc, Severity::Error, message));
        let Some(case) = self.justifier(doc, "BC") else {
            return error(if self.justified(doc) {
                format!("{id} is justified, but not by a BC (Caso de Negocio): link one via \"justified_by\"")
            } else {
                format!("{id} needs a \"justified_by\" link to an approved (or closed) BC (Caso de Negocio) before it can generate work orders")
            });
        };
        if !is_accepted(case) {
            let (case, status) = (&case.node.id, &case.node.status);
            return error(format!("{id}'s business case {case} is not yet \"approved\"/\"closed\" (currently \"{status}\")"));
        }
        if doc.node.kind != "FR" {
            return None;
        }
        let severity = if self.publishing {
            Severity::Error
        } else {
            Severity::Warning
        };
        let message = match self.justifier(doc, "PRD") {
            None if passage_exception(doc).is_some() => return None,
            None => format!("{id} is justified, but not by a PRD: link one via \"justified_by\" (or declare \"## Excepción de pasaje\" when its whole scope is a single change)"),
            Some(prd) if is_accepted(prd) => return None,
            Some(prd) => {
                let (prd, status) = (&prd.node.id, &prd.node.status);
                format!("{id}'s PRD {prd} is not yet \"approved\"/\"closed\" (currently \"{status}\")")
            }
        };
        Some(violation(doc, severity, message))
    }

    fn feature(&self, doc: &ParsedDoc) -> Vec<DriftIssue> {
        if doc.node.kind == "MRD" {
            return if self.justified(doc) {
                Vec::new()
            } else {
                vec![Self::unjustified(doc)]
            };
        }
        let severity = if self.publishing {
            Severity::Error
        } else {
            Severity::Warning
        };
        let id = &doc.node.id;
        let mut issues: Vec<_> = self.business_case(doc).into_iter().collect();
        let missing = missing_sections(doc.node.kind, &doc.node.body);
        if !missing.is_empty() {
            let message = missing_sections_message(id, &missing);
            issues.push(violation(doc, severity, message));
        } else if doc.node.kind == "FR" && !has_acceptance_item(&doc.node.body) {
            issues.push(violation(doc, severity, format!("{id} needs at least one verifiable item (a \"- [ ]\" or \"- [x]\" line) under \"{ACCEPTANCE_HEADING}\"")));
        }
        if is_accepted(doc) && !self.architected(id) {
            issues.push(DriftIssue {
                kind: "feature_without_blueprint",
                ..violation(doc, Severity::Warning, format!("{id} is approved but has no blueprint architecting it: it needs a design (SDD/ADR) that declares it in \"architects\" before it can reach planning"))
            });
        }
        issues
    }

    fn business(&self, doc: &ParsedDoc) -> Vec<DriftIssue> {
        let mut issues = Vec::new();
        if !self.justified(doc) {
            issues.push(Self::unjustified(doc));
        }
        let missing = missing_sections("BC", &doc.node.body);
        if !missing.is_empty() {
            let message = missing_sections_message(&doc.node.id, &missing);
            issues.push(violation(doc, Severity::Error, message));
        }
        issues
    }

    fn blueprint(&self, doc: &ParsedDoc) -> Vec<DriftIssue> {
        let id = &doc.node.id;
        let mut issues = Vec::new();
        if doc.list("architects").next().is_none() {
            issues.push(DriftIssue {
                kind: "blueprint_without_feature",
                ..violation(doc, Severity::Error, format!("{id} needs a non-empty \"architects\": a blueprint must say which PRD/FR it designs"))
            });
        }
        if doc.list("impacts_paths").next().is_none() {
            issues.push(violation(doc, Severity::Error, format!("{id} needs a non-empty \"impacts_paths\": a blueprint must declare the code it governs")));
        }
        let checklist = tasks_section(&doc.node.body).is_some_and(|tasks| {
            tasks
                .split('\n')
                .any(|line| CHECKLIST_LINE.is_match(js_trim(line)))
        });
        if !checklist {
            issues.push(violation(doc, Severity::Error, format!("{id} needs a \"## Tareas\"/\"## Tasks\" checklist with at least one item before work orders can be generated from it")));
        }
        let unapproved: Vec<&str> = doc
            .list("architects")
            .filter(|target| {
                self.by_id
                    .get(target)
                    .is_some_and(|d| d.node.label == "Feature" && !is_accepted(d))
            })
            .collect();
        if !unapproved.is_empty() {
            let targets = unapproved.join(", ");
            issues.push(violation(doc, Severity::Warning, format!("{id} (design_before_approval) architects {targets}, which is not yet \"approved\"/\"closed\"")));
        }
        issues
    }

    fn check(&self, doc: &ParsedDoc) -> Vec<DriftIssue> {
        match doc.node.kind {
            "FB" => self.feedback(doc),
            "ART" => Self::artifact(doc),
            "MRD" | "PRD" | "FR" => self.feature(doc),
            "SDD" | "ADR" => self.blueprint(doc),
            "BC" => self.business(doc),
            _ if filled(doc, "source_task") => Vec::new(),
            _ => {
                let id = &doc.node.id;
                vec![violation(doc, Severity::Error, format!("{id} has no \"source_task\": work orders must come from `prdm wo generate` against a blueprint checklist"))]
            }
        }
    }
}

fn has_acceptance_item(body: &str) -> bool {
    let mut lines = body.split('\n').map(js_trim);
    lines.any(|line| line == ACCEPTANCE_HEADING)
        && lines
            .take_while(|line| !NEXT_HEADING_LINE.is_match(line))
            .any(|line| CHECKLIST_LINE.is_match(line))
}

/// Every violation, in the order of the documents. With `publishing`, the rules of sections and of
/// the parent PRD are errors instead of warnings.
#[must_use]
pub fn check_lifecycle(
    docs: &[&ParsedDoc],
    grandfathered: &[GrandfatheredDoc],
    publishing: bool,
) -> Vec<DriftIssue> {
    let project = Project {
        docs,
        by_id: docs.iter().map(|d| (d.node.id.as_str(), *d)).collect(),
        publishing,
    };
    let mut issues = Vec::new();
    for doc in docs {
        if let Some(entry) = grandfathered.iter().find(|g| g.id == doc.node.id) {
            if entry.hash == doc.node.content_hash {
                continue;
            }
            let id = &doc.node.id;
            issues.push(violation(doc, Severity::Warning, format!("{id} grandfathering lapsed (its content changed since it was exempted); lifecycle rules now apply")));
        }
        issues.extend(project.check(doc));
    }
    issues
}
