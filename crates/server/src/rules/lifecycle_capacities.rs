//! What a project did in the last 7 and 30 days (`computeCapacities` of `lifecycle/check.ts`).

use std::collections::HashSet;

use chrono::{Days, NaiveDate};
use serde::Serialize;

use super::frontmatter_document::ParsedDoc;
use super::lifecycle::{
    delivered_work_orders_of, feedback_resolved_pending_close, is_architected, passage_exception,
    work_orders_of,
};

const CAPACITY_DAYS: [u64; 2] = [7, 30];
const KINDS: [&str; 7] = ["PRD", "FR", "SDD", "ADR", "WO", "BC", "FB"];
const FEATURE_KINDS: [&str; 2] = ["PRD", "FR"];

#[derive(Debug, Clone, Serialize)]
pub struct Capacities {
    pub windows: Vec<CapacityWindow>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapacityWindow {
    pub days: u64,
    pub created_by_kind: Vec<KindCount>,
    pub features: Vec<FeatureCount>,
    pub feedback: FeedbackCount,
    pub passage_exceptions: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct KindCount {
    pub kind: &'static str,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureCount {
    pub kind: &'static str,
    pub created: usize,
    pub with_design: usize,
    pub with_work_orders: usize,
    pub delivered: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackCount {
    pub created: usize,
    pub new: usize,
    pub triaged: usize,
    pub closed: usize,
    pub pending_close: usize,
}

fn feature_count(kind: &'static str, created: &[&ParsedDoc], docs: &[ParsedDoc]) -> FeatureCount {
    let of_kind: Vec<&&ParsedDoc> = created.iter().filter(|d| d.kind() == kind).collect();
    let mut count = FeatureCount {
        kind,
        created: of_kind.len(),
        with_design: 0,
        with_work_orders: 0,
        delivered: 0,
    };
    for feature in of_kind {
        if !is_architected(docs, &feature.node.id) {
            continue;
        }
        count.with_design += 1;
        let ids = HashSet::from([feature.node.id.as_str()]);
        let all = work_orders_of(&ids, docs).len();
        if all > 0 {
            count.with_work_orders += 1;
            count.delivered += usize::from(delivered_work_orders_of(&ids, docs).len() == all);
        }
    }
    count
}

fn window(days: u64, docs: &[ParsedDoc], today: NaiveDate) -> CapacityWindow {
    let since = today
        .checked_sub_days(Days::new(days - 1))
        .unwrap_or(NaiveDate::MIN);
    let (since, today) = (since.to_string(), today.to_string());
    let created: Vec<&ParsedDoc> = docs
        .iter()
        .filter(|d| {
            d.node.created_at.as_ref().is_some_and(|at| {
                let day = at.get(..10).unwrap_or(at);
                day >= since.as_str() && day <= today.as_str()
            })
        })
        .collect();
    let feedback: Vec<&&ParsedDoc> = created.iter().filter(|d| d.kind() == "FB").collect();
    let by_status = |statuses: &[&str]| {
        feedback
            .iter()
            .filter(|d| statuses.contains(&d.text("status").unwrap_or("new")))
            .count()
    };
    CapacityWindow {
        days,
        created_by_kind: KINDS
            .into_iter()
            .map(|kind| KindCount {
                kind,
                total: created.iter().filter(|d| d.kind() == kind).count(),
            })
            .collect(),
        features: FEATURE_KINDS
            .into_iter()
            .map(|kind| feature_count(kind, &created, docs))
            .collect(),
        feedback: FeedbackCount {
            created: feedback.len(),
            new: by_status(&["new"]),
            triaged: by_status(&["triaged"]),
            closed: by_status(&["closed", "dismissed", "duplicate"]),
            pending_close: docs
                .iter()
                .filter(|d| d.kind() == "FB")
                .filter(|d| feedback_resolved_pending_close(d, docs).is_some())
                .count(),
        },
        passage_exceptions: created
            .iter()
            .filter(|d| passage_exception(d).is_some())
            .count(),
    }
}

/// `today` is the current UTC date.
#[must_use]
pub fn compute_capacities(docs: &[ParsedDoc], today: NaiveDate) -> Capacities {
    Capacities {
        windows: CAPACITY_DAYS
            .into_iter()
            .map(|days| window(days, docs, today))
            .collect(),
    }
}
