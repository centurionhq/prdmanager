//! What makes a `create_draft` card legitimate (`construir/draft-rules.ts`), checked at proposal and
//! again at confirmation.

use serde_json::{Map, Value};

use crate::rules::frontmatter_document::ParsedDoc;

const LINKS: [&str; 7] = [
    "initiativeId",
    "prdId",
    "passageException",
    "architects",
    "impactsPaths",
    "justifiedBy",
    "providesContextFor",
];
const PASSAGE_EXCEPTION_HEADING: &str = "## Excepción de pasaje";

pub(super) type Refusal = (&'static str, String);

/// The only links each kind takes.
fn takes(kind: &str) -> &'static [&'static str] {
    match kind {
        "PRD" => &["initiativeId"],
        "MRD" => &["justifiedBy"],
        "FR" => &["initiativeId", "prdId", "passageException"],
        "SDD" | "ADR" => &["architects", "impactsPaths"],
        "ART" => &["providesContextFor"],
        _ => &[],
    }
}

fn kind_of(doc: &ParsedDoc) -> &str {
    doc.frontmatter
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn approved<'a>(docs: &'a [ParsedDoc], kinds: &[&str]) -> Vec<&'a ParsedDoc> {
    docs.iter()
        .filter(|doc| {
            kinds.contains(&kind_of(doc))
                && matches!(doc.node.status.as_str(), "approved" | "closed")
        })
        .collect()
}

fn named(docs: &[&ParsedDoc]) -> String {
    if docs.is_empty() {
        return "none".to_owned();
    }
    let named: Vec<String> = docs
        .iter()
        .map(|doc| format!("{} ({})", doc.node.id, doc.node.title))
        .collect();
    named.join(", ")
}

fn among(
    ids: &[&str],
    candidates: &[&ParsedDoc],
    code: &'static str,
    what: &str,
) -> Result<(), Refusal> {
    let known = |id: &&str| candidates.iter().any(|doc| doc.node.id == *id);
    if ids.iter().all(known) {
        return Ok(());
    }
    Err((code, format!("{what}: {}", named(candidates))))
}

fn list(value: &Value) -> Option<Vec<&str>> {
    value
        .as_array()
        .map(|all| all.iter().filter_map(Value::as_str).collect())
}

pub(super) fn allowed(
    docs: &[ParsedDoc],
    draft: &Value,
    has_document: bool,
) -> Result<(), Refusal> {
    if has_document {
        return Err((
            "document_exists",
            "this conversation already has a document; edit that one".into(),
        ));
    }
    let kind = draft["documentKind"].as_str().unwrap_or_default();
    let given = |link: &str| !draft[link].is_null();
    let mut extra: Vec<&str> = LINKS
        .into_iter()
        .filter(|link| given(link) && !takes(kind).contains(link))
        .collect();
    if given("prdId") && given("passageException") && !extra.contains(&"passageException") {
        extra.push("passageException");
    }
    if !extra.is_empty() {
        return Err((
            "unexpected_field",
            format!("{kind} does not take {} here", extra.join(", ")),
        ));
    }

    if matches!(kind, "PRD" | "FR") {
        let initiatives = approved(docs, &["BC"]);
        if initiatives.is_empty() {
            return Err(("no_approved_initiative", format!("there is no approved BC, so no {kind} can be created yet: tell the person and offer to draft the BC")));
        }
        let wanted = draft["initiativeId"].as_str().unwrap_or_default();
        let what = format!("a {kind} needs the initiativeId of an approved BC");
        among(&[wanted], &initiatives, "initiative_not_approved", &what)?;
    }
    if kind == "FR" && !given("passageException") {
        let prds = approved(docs, &["PRD"]);
        let Some(prd) = draft["prdId"].as_str() else {
            return Err(("prd_required", format!("a FR needs the prdId of an approved PRD ({}), or passageException when it is one small change", named(&prds))));
        };
        among(
            &[prd],
            &prds,
            "prd_not_approved",
            "prdId must be an approved PRD",
        )?;
    }
    if matches!(kind, "SDD" | "ADR") {
        let features = approved(docs, &["PRD", "FR"]);
        let Some(architects) = list(&draft["architects"]) else {
            return Err((
                "architects_required",
                format!(
                    "a {kind} needs architects, the PRD/FR it designs: {}",
                    named(&features)
                ),
            ));
        };
        among(
            &architects,
            &features,
            "feature_not_approved",
            "architects must be approved PRD/FR",
        )?;
        if !given("impactsPaths") {
            return Err((
                "impacts_paths_required",
                format!("a {kind} needs impactsPaths, the code it governs: ask the person"),
            ));
        }
    }
    if let Some(ids) = list(&draft["justifiedBy"]) {
        // A discarded or repeated feedback justifies nothing.
        let evidence: Vec<&ParsedDoc> = docs
            .iter()
            .filter(|doc| {
                matches!(kind_of(doc), "FB" | "ART")
                    && !matches!(doc.node.status.as_str(), "dismissed" | "duplicate")
            })
            .collect();
        among(
            &ids,
            &evidence,
            "evidence_not_found",
            "justifiedBy must be feedback or artifacts that exist (see search_evidence)",
        )?;
    }
    if let Some(ids) = list(&draft["providesContextFor"]) {
        among(
            &ids,
            &approved(docs, &["MRD", "BC", "PRD", "FR"]),
            "feature_not_approved",
            "providesContextFor must be approved documents",
        )?;
    }
    Ok(())
}

/// What the confirmed card writes into the new draft: its frontmatter fields and what follows the body.
pub(super) fn content(draft: &Value) -> (Map<String, Value>, Option<String>) {
    let mut justified: Vec<Value> = draft["justifiedBy"].as_array().cloned().unwrap_or_default();
    justified.extend(
        ["initiativeId", "prdId"]
            .iter()
            .filter(|key| draft[**key].as_str().is_some_and(|id| !id.is_empty()))
            .map(|key| draft[*key].clone()),
    );
    let mut fields = Map::new();
    if !justified.is_empty() {
        fields.insert("justified_by".into(), justified.into());
    }
    for (link, field) in [
        ("architects", "architects"),
        ("impactsPaths", "impacts_paths"),
        ("providesContextFor", "provides_context_for"),
    ] {
        if !draft[link].is_null() {
            fields.insert(field.into(), draft[link].clone());
        }
    }
    // One line, so the reason cannot open sections of its own.
    let appendix = draft["passageException"]
        .as_str()
        .filter(|reason| !reason.is_empty())
        .map(|reason| {
            let line: Vec<&str> = reason.split_whitespace().collect();
            format!("{PASSAGE_EXCEPTION_HEADING}\n\n{}", line.join(" "))
        });
    (fields, appendix)
}
