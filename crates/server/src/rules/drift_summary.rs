//! `summarizeRefreshReport` of `sync/report-summary.ts`: counts plus one filtered page of issues.

use super::drift::{Governed, GovernedStatus, Issue, IssueKind, Severity, WorkOrderUpdate};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Hard ceiling of a serialized summary, enforced at the MCP edge.
pub const MAX_BYTES: usize = 65_536;
pub const DEFAULT_ISSUE_PAGE_LIMIT: usize = 25;
pub const MAX_ISSUE_PAGE_LIMIT: usize = 50;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Report {
    pub documents: u64,
    /// Documents that could not be read, passed through as they are.
    pub errors: Vec<Value>,
    pub has_blocking_issues: bool,
    pub baseline_written: bool,
    pub issues: Vec<Issue>,
    pub governed: Vec<Governed>,
    pub work_order_updates: Vec<WorkOrderUpdate>,
}

/// A limit or offset that is not a positive integer must arrive as `None`.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default)]
pub struct Options {
    pub kind: Option<IssueKind>,
    pub severity: Option<Severity>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Errors {
    pub total: usize,
    pub items: Vec<Value>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issues {
    pub total: usize,
    pub by_kind: Map<String, Value>,
    pub by_severity: Map<String, Value>,
    pub matched: usize,
    pub items: Vec<Issue>,
    pub limit: usize,
    pub offset: usize,
    pub next_offset: Option<usize>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GovernedCounts {
    pub total: usize,
    pub synced: usize,
    pub out_of_sync: usize,
    pub by_reason: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Updates {
    pub total: usize,
    pub items: Vec<WorkOrderUpdate>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub documents: u64,
    pub has_blocking_issues: bool,
    pub baseline_written: bool,
    pub errors: Errors,
    pub issues: Issues,
    pub governed: GovernedCounts,
    pub work_order_updates: Updates,
}

/// Occurrences of each value, keyed as it serializes.
fn count<T: Serialize>(values: impl Iterator<Item = T>) -> Map<String, Value> {
    let mut counts = Map::new();
    for value in values {
        if let Ok(Value::String(key)) = serde_json::to_value(value) {
            let seen = counts.get(&key).and_then(Value::as_u64).unwrap_or(0);
            counts.insert(key, Value::from(seen + 1));
        }
    }
    counts
}

#[must_use]
pub fn summarize(report: &Report, options: Options) -> Summary {
    let limit = options
        .limit
        .filter(|&limit| limit >= 1)
        .map_or(DEFAULT_ISSUE_PAGE_LIMIT, |limit| {
            limit.min(MAX_ISSUE_PAGE_LIMIT)
        });
    let offset = options.offset.unwrap_or(0);
    let filtered: Vec<&Issue> = report
        .issues
        .iter()
        .filter(|i| options.kind.is_none_or(|kind| i.kind == kind))
        .filter(|i| {
            options
                .severity
                .is_none_or(|severity| i.severity == severity)
        })
        .collect();
    let items: Vec<Issue> = filtered
        .iter()
        .skip(offset)
        .take(limit)
        .copied()
        .cloned()
        .collect();
    let mut by_severity = count(report.issues.iter().map(|i| i.severity));
    for severity in ["error", "warning"] {
        by_severity.entry(severity).or_insert(Value::from(0));
    }
    let synced = report
        .governed
        .iter()
        .filter(|g| g.status == GovernedStatus::Synced)
        .count();
    let next = offset.saturating_add(limit);

    Summary {
        documents: report.documents,
        has_blocking_issues: report.has_blocking_issues,
        baseline_written: report.baseline_written,
        errors: Errors {
            total: report.errors.len(),
            items: report.errors.clone(),
            truncated: false,
        },
        issues: Issues {
            total: report.issues.len(),
            by_kind: count(report.issues.iter().map(|i| i.kind)),
            by_severity,
            matched: filtered.len(),
            truncated: items.len() < filtered.len(),
            next_offset: (next < filtered.len()).then_some(next),
            items,
            limit,
            offset,
        },
        governed: GovernedCounts {
            total: report.governed.len(),
            synced,
            out_of_sync: report.governed.len() - synced,
            by_reason: count(report.governed.iter().map(|g| g.reason)),
        },
        work_order_updates: Updates {
            total: report.work_order_updates.len(),
            items: report.work_order_updates.clone(),
        },
    }
}
