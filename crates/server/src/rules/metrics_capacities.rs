//! `computeCapacities` of `lifecycle/check.ts` with what it counts: passage exceptions and feedback
//! whose work was delivered.

use super::drift_doc::Doc;
use chrono::{DateTime, Duration, Utc};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct KindCount {
    pub kind: &'static str,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureLine {
    pub kind: &'static str,
    pub created: usize,
    pub with_design: usize,
    pub with_work_orders: usize,
    pub delivered: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Feedback {
    pub created: usize,
    pub new: usize,
    pub triaged: usize,
    pub closed: usize,
    pub pending_close: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    pub days: i64,
    pub created_by_kind: Vec<KindCount>,
    pub features: Vec<FeatureLine>,
    pub feedback: Feedback,
    pub passage_exceptions: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Capacities {
    pub windows: Vec<Window>,
}

/// The reason an FR declares under `## Excepción de pasaje`; an empty section is no exception.
#[must_use]
pub fn passage_exception(doc: &Doc) -> Option<&str> {
    if doc.node.kind != "FR" {
        return None;
    }
    // Headings start at the first column, as in Node's `^##\s+`.
    let heading = |line: &str| {
        line.strip_prefix("##")
            .filter(|rest| rest.starts_with(char::is_whitespace))
            .map(|rest| rest.trim().to_lowercase())
    };
    let mut lines = doc.node.body.lines();
    lines.find(|line| heading(line).as_deref() == Some("excepción de pasaje"))?;
    let line = lines
        .take_while(|line| heading(line).is_none())
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    let reason = match line.strip_prefix(['-', '*']) {
        Some(rest) if rest.starts_with(char::is_whitespace) => rest.trim_start(),
        _ => line,
    };
    let reason = reason
        .strip_prefix('>')
        .map_or(reason, str::trim_start)
        .trim();
    (!reason.is_empty()).then_some(reason)
}

fn work_orders_of<'a>(features: &[&str], docs: &'a [Doc]) -> Vec<&'a Doc> {
    let blueprints: Vec<&str> = docs
        .iter()
        .filter(|d| features.iter().any(|f| d.architects(f)))
        .map(Doc::id)
        .collect();
    let mut orders: Vec<&Doc> = docs
        .iter()
        .filter(|d| {
            d.is_work_order()
                && d.frontmatter
                    .implements
                    .iter()
                    .any(|bp| blueprints.contains(&bp.as_str()))
        })
        .collect();
    orders.sort_by(|a, b| a.id().cmp(b.id()));
    orders
}

/// A work order delivered work when it is done and says which commit did it.
fn is_delivered(wo: &Doc) -> bool {
    wo.node.status == "done" && !wo.frontmatter.resolved_by.is_empty()
}

/// The work order that delivered what a still open feedback asked for, the lowest id first.
#[must_use]
pub fn resolved_pending_close<'a>(feedback: &Doc, docs: &'a [Doc]) -> Option<&'a Doc> {
    if !matches!(
        feedback.frontmatter.status.as_deref(),
        Some("new" | "triaged")
    ) {
        return None;
    }
    let id = feedback.id();
    let mut features: Vec<&str> = feedback
        .frontmatter
        .informs
        .iter()
        .map(String::as_str)
        .collect();
    features.extend(
        docs.iter()
            .filter(|d| d.node.label == "Feature")
            .filter(|d| d.frontmatter.justified_by.iter().flatten().any(|j| j == id))
            .map(Doc::id),
    );
    work_orders_of(&features, docs)
        .into_iter()
        .find(|wo| is_delivered(wo))
}

fn feature_line(kind: &'static str, created: &[&Doc], docs: &[Doc]) -> FeatureLine {
    let mut line = FeatureLine {
        kind,
        created: 0,
        with_design: 0,
        with_work_orders: 0,
        delivered: 0,
    };
    for feature in created.iter().filter(|d| d.node.kind == kind) {
        line.created += 1;
        if !docs.iter().any(|d| d.architects(feature.id())) {
            continue;
        }
        line.with_design += 1;
        let orders = work_orders_of(&[feature.id()], docs);
        if orders.is_empty() {
            continue;
        }
        line.with_work_orders += 1;
        line.delivered += usize::from(orders.iter().all(|wo| is_delivered(wo)));
    }
    line
}

fn window(days: i64, docs: &[Doc], now: DateTime<Utc>) -> Window {
    let day = |at: DateTime<Utc>| at.format("%Y-%m-%d").to_string();
    let (since, today) = (day(now - Duration::days(days - 1)), day(now));
    let created: Vec<&Doc> = docs
        .iter()
        .filter(|d| {
            d.node.created_at.as_deref().is_some_and(|at| {
                let date: String = at.chars().take(10).collect();
                date >= since && date <= today
            })
        })
        .collect();
    let feedback: Vec<&&Doc> = created.iter().filter(|d| d.node.kind == "FB").collect();
    let in_status = |statuses: &[&str]| {
        feedback
            .iter()
            .filter(|d| statuses.contains(&d.frontmatter.status.as_deref().unwrap_or("new")))
            .count()
    };
    Window {
        days,
        created_by_kind: ["PRD", "FR", "SDD", "ADR", "WO", "BC", "FB"]
            .into_iter()
            .map(|kind| KindCount {
                kind,
                total: created.iter().filter(|d| d.node.kind == kind).count(),
            })
            .collect(),
        features: ["PRD", "FR"]
            .into_iter()
            .map(|kind| feature_line(kind, &created, docs))
            .collect(),
        feedback: Feedback {
            created: feedback.len(),
            new: in_status(&["new"]),
            triaged: in_status(&["triaged"]),
            closed: in_status(&["closed", "dismissed", "duplicate"]),
            // All of them, not only the window's: it is debt that is still open.
            pending_close: docs
                .iter()
                .filter(|d| d.node.kind == "FB" && resolved_pending_close(d, docs).is_some())
                .count(),
        },
        passage_exceptions: created
            .iter()
            .filter(|d| passage_exception(d).is_some())
            .count(),
    }
}

/// The last 7 and 30 UTC calendar days, today included.
#[must_use]
pub fn capacities(docs: &[Doc], now: DateTime<Utc>) -> Capacities {
    Capacities {
        windows: [7, 30]
            .into_iter()
            .map(|days| window(days, docs, now))
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_heading_at_the_first_column_declares_an_exception() {
        let mut doc = Doc::default();
        doc.node.kind = "FR".to_owned();
        doc.node.body = "  ## Excepción de pasaje\nmotivo".to_owned();
        assert_eq!(passage_exception(&doc), None);
        doc.node.body = "## Excepción de pasaje\n\n- motivo".to_owned();
        assert_eq!(passage_exception(&doc), Some("motivo"));
    }
}
