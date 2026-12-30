//! Feedback triage: how text links to features (`feedback/triage.ts`, `graph/search-terms.ts`) and
//! what each lifecycle action accepts (`feedback/link.ts`, `feedback/ingest.ts`). Pure: the search
//! and the writes are the caller's.

use super::frontmatter_document::ParsedDoc;
use regex::Regex;
use serde::{Deserialize, Serialize};

const TITLE_MAX: usize = 80;
const FEEDBACK_TITLE_MAX: usize = 120;
const MAX_TERMS: usize = 32;
pub const BATCH_MAX_IDS: usize = 200;

const STOPWORDS: &str = "the and for with that this from are was were have has not but you your our can will into about \
los las del por para con una uno unos unas que como más pero sus ese esa esto este esta hay muy sin sobre \
entre cuando donde también porque desde hasta ser son fue era han tiene tienen puede pueden";

/// The first `max` UTF-16 units, as `String.prototype.slice` counts.
fn truncate(text: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in text.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &text[..at];
        }
    }
    text
}

/// MRD/PRD/FR ids mentioned in the text, once each, in order of appearance.
///
/// # Panics
/// Never: the pattern is constant.
#[must_use]
pub fn feature_mentions(text: &str) -> Vec<String> {
    let pattern =
        Regex::new(r"(?-u:\b)(?:MRD|PRD|FR)-[0-9]{3,}(?-u:\b)").expect("constant pattern");
    let mut ids: Vec<String> = Vec::new();
    for found in pattern.find_iter(text) {
        if !ids.iter().any(|id| id == found.as_str()) {
            ids.push(found.as_str().to_owned());
        }
    }
    ids
}

/// The words of the text worth searching for.
///
/// # Panics
/// Never: the pattern is constant.
#[must_use]
pub fn query_terms(text: &str) -> Vec<String> {
    let pattern = Regex::new(r"[\p{L}\p{N}]{3,}").expect("constant pattern");
    let mut terms: Vec<String> = Vec::new();
    for found in pattern.find_iter(&text.to_lowercase()) {
        let term = found.as_str();
        if !STOPWORDS.split_whitespace().any(|w| w == term) && !terms.iter().any(|t| t == term) {
            terms.push(term.to_owned());
        }
        if terms.len() >= MAX_TERMS {
            break;
        }
    }
    terms
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub auto_link_margin: f64,
    pub auto_link_min_score: f64,
    pub min_matched_terms: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Candidate {
    pub id: String,
    pub score: f64,
    /// Title, body and tags: what the fulltext index covers.
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Mention,
    Score,
    None,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub title: String,
    pub parent_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub auto_link_to: Vec<String>,
    pub reason: Reason,
    pub proposal: Option<Proposal>,
}

/// The title of a proposal: the first sentence (or line) of the text.
#[must_use]
pub fn proposal_title(text: &str) -> &str {
    let line = text
        .split('\n')
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let sentence = match line.find('.') {
        Some(end) if end > 0 => &line[..end],
        _ => line,
    };
    truncate(sentence, TITLE_MAX)
}

/// `mentions` are those of [`feature_mentions`] that are features; `candidates`, best first. Explicit
/// mentions win; else the top candidate must clearly beat the next and share enough words.
#[must_use]
pub fn decide(
    text: &str,
    mentions: &[String],
    candidates: &[Candidate],
    settings: Settings,
) -> Decision {
    let mut auto_link_to = mentions.to_vec();
    let mut reason = Reason::Mention;
    if mentions.is_empty() {
        reason = Reason::None;
        if let Some(top) = candidates.first() {
            let clear = candidates
                .get(1)
                .is_none_or(|next| top.score >= next.score * settings.auto_link_margin);
            if clear && top.score >= settings.auto_link_min_score {
                let haystack = top.text.to_lowercase();
                let matched = query_terms(text)
                    .iter()
                    .filter(|t| haystack.contains(*t))
                    .count();
                if matched >= settings.min_matched_terms {
                    auto_link_to = vec![top.id.clone()];
                    reason = Reason::Score;
                }
            }
        }
    }
    let proposal = auto_link_to.is_empty().then(|| Proposal {
        title: proposal_title(text).to_owned(),
        parent_id: candidates.first().map(|c| c.id.clone()),
    });
    Decision {
        auto_link_to,
        reason,
        proposal,
    }
}

/// The first line with something to say, without the markdown marks around it.
#[must_use]
pub fn feedback_title(text: &str) -> &str {
    let mark = |c: char| c.is_whitespace() || "`*_~".contains(c);
    text.lines()
        .map(|line| {
            line.trim()
                .trim_start_matches(|c| mark(c) || "#>-+".contains(c))
                .trim_end_matches(mark)
        })
        // A bare "Feedback" heading is the wrapper the template adds.
        .find(|line| !line.is_empty() && line.to_lowercase() != "feedback")
        .map_or("", |line| truncate(line, FEEDBACK_TITLE_MAX))
}

fn feedback<'a>(docs: &'a [ParsedDoc], id: &str) -> Result<&'a ParsedDoc, String> {
    let doc = docs
        .iter()
        .find(|d| d.id() == id)
        .ok_or_else(|| format!("feedback {id} not found"))?;
    if doc.node.label != "Feedback" || doc.node.kind != "FB" {
        return Err(format!("{id} is not Feedback"));
    }
    Ok(doc)
}

fn status(doc: &ParsedDoc) -> &str {
    doc.text("status").unwrap_or("undefined")
}

fn informs_targets(docs: &[ParsedDoc], informs: &[String]) -> Result<(), String> {
    for id in informs {
        let target = docs
            .iter()
            .find(|d| d.id() == id)
            .ok_or_else(|| format!("informs target {id} not found"))?;
        if target.node.label != "Feature" {
            let label = &target.node.label;
            return Err(format!(
                "informs target {id} must be a Feature, got {label}"
            ));
        }
    }
    Ok(())
}

/// What the feedback informs plus what is asked, without repeats.
fn merged<'a>(current: impl Iterator<Item = &'a str>, requested: &'a [String]) -> Vec<String> {
    let mut all: Vec<String> = Vec::new();
    for id in current.chain(requested.iter().map(String::as_str)) {
        if !all.iter().any(|known| known == id) {
            all.push(id.to_owned());
        }
    }
    all
}

/// `triage_feedback`: the `informs` to write on a `new` feedback.
///
/// # Errors
/// With the message Node gives when the request or the documents do not allow it.
pub fn triage(
    docs: &[ParsedDoc],
    id: &str,
    informs: &[String],
    root: Option<bool>,
) -> Result<Vec<String>, String> {
    if informs.is_empty() && root != Some(true) {
        return Err(
            "triage_feedback requires \"informs\" (one or more feature ids) or \"root: true\""
                .to_owned(),
        );
    }
    let doc = feedback(docs, id)?;
    if status(doc) != "new" {
        return Err(format!(
            "{id} is \"{}\"; only new feedback can be triaged",
            status(doc)
        ));
    }
    informs_targets(docs, informs)?;
    Ok(merged(doc.list("informs"), informs))
}

/// `link_feedback`: any status; the `informs` to write.
///
/// # Errors
/// With the message Node gives; with nothing to link, it lists the links the feedback has.
pub fn link(
    docs: &[ParsedDoc],
    id: &str,
    informs: &[String],
    root: Option<bool>,
) -> Result<Vec<String>, String> {
    let doc = feedback(docs, id)?;
    if informs.is_empty() && root.is_none() {
        return Err(empty_link_message(docs, doc));
    }
    informs_targets(docs, informs)?;
    Ok(merged(doc.list("informs"), informs))
}

fn empty_link_message(docs: &[ParsedDoc], doc: &ParsedDoc) -> String {
    let id = doc.id();
    let header = "link_feedback requires \"informs\" (one or more feature ids) or \"root: true\"";
    let mut lines = Vec::new();
    let listed = |field| doc.list(field).collect::<Vec<_>>();
    let informs = listed("informs");
    if !informs.is_empty() {
        lines.push(format!("informs: [{}]", informs.join(", ")));
    }
    if doc.flag("root") {
        lines.push("root: true".to_owned());
    }
    let mut cited: Vec<&str> = docs
        .iter()
        .filter(|d| d.list("justified_by").any(|j| j == id))
        .map(ParsedDoc::id)
        .collect();
    cited.sort_unstable();
    if !cited.is_empty() {
        lines.push(format!("cited by: [{}] (justified_by)", cited.join(", ")));
    }
    let quoted = |field| doc.text(field).map(|v| format!("{field}: \"{v}\""));
    let plain = |field| doc.text(field).map(|v| format!("{field}: {v}"));
    let resolved_by = listed("resolved_by");
    let resolved =
        (!resolved_by.is_empty()).then(|| format!("resolved_by: [{}]", resolved_by.join(", ")));
    let trace = match status(doc) {
        "closed" => Some(vec![quoted("close_reason"), plain("closed_by"), resolved]),
        "dismissed" => Some(vec![quoted("dismiss_reason")]),
        "duplicate" => Some(vec![plain("duplicate_of")]),
        _ => None,
    };
    if let Some(trace) = trace {
        let trace: Vec<String> = trace.into_iter().flatten().collect();
        let detail = if trace.is_empty() {
            String::new()
        } else {
            format!(" ({})", trace.join("; "))
        };
        lines.push(format!("status: {}{detail}", status(doc)));
    }
    if lines.is_empty() {
        return header.to_owned();
    }
    let lines: Vec<String> = lines.iter().map(|line| format!("  - {line}")).collect();
    format!("{header}. {id} already has:\n{}", lines.join("\n"))
}

fn is_open(doc: &ParsedDoc) -> bool {
    matches!(status(doc), "new" | "triaged")
}

fn open_feedback(docs: &[ParsedDoc], id: &str, verb: &str) -> Result<(), String> {
    let doc = feedback(docs, id)?;
    if is_open(doc) {
        return Ok(());
    }
    Err(format!(
        "{id} is \"{}\"; only new or triaged feedback can be {verb}",
        status(doc)
    ))
}

/// `dismiss_feedback`.
///
/// # Errors
/// If the feedback does not exist or is already terminal.
pub fn dismiss(docs: &[ParsedDoc], id: &str) -> Result<(), String> {
    open_feedback(docs, id, "dismissed")
}

/// The target of a duplicate: `triage_batch` checks it once, before any item.
///
/// # Errors
/// If it does not exist or is not feedback.
pub fn duplicate_target(docs: &[ParsedDoc], duplicate_of: &str) -> Result<(), String> {
    let target = docs
        .iter()
        .find(|d| d.id() == duplicate_of)
        .ok_or_else(|| format!("duplicate target {duplicate_of} not found"))?;
    if target.node.label != "Feedback" {
        return Err(format!("duplicate target {duplicate_of} is not Feedback"));
    }
    Ok(())
}

/// `mark_duplicate`.
///
/// # Errors
/// If either end does not allow it.
pub fn duplicate(docs: &[ParsedDoc], id: &str, duplicate_of: &str) -> Result<(), String> {
    open_feedback(docs, id, "marked as duplicate")?;
    if duplicate_of == id {
        return Err(format!("feedback {id} cannot be a duplicate of itself"));
    }
    duplicate_target(docs, duplicate_of)
}

/// `close_feedback`.
///
/// # Errors
/// If the feedback does not exist or is already terminal.
pub fn close(docs: &[ParsedDoc], id: &str) -> Result<(), String> {
    let doc = feedback(docs, id)?;
    if is_open(doc) {
        return Ok(());
    }
    let status = status(doc);
    Err(format!("cannot close {id}: status is \"{status}\" (terminal); only new or triaged feedback can be closed"))
}
