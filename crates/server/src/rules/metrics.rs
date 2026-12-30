//! `computeMetrics` of `metrics/metrics.ts`, and which features are traced (`graph/falkor/store.ts`).
//! Pure: the graph rows and the clock come from the caller.

use super::frontmatter_document::ParsedDoc;
use super::lifecycle_capacities::{compute_capacities, Capacities};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MS_PER_DAY: i64 = 86_400_000;
const STALE_PENDING_DAYS: i64 = 7;
pub const SLOW_RESOLUTION_HOURS: u32 = 24;
pub const SLOW_RESOLUTION_ITEMS: usize = 10;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Raw {
    pub governed_total: u64,
    pub governed_synced: u64,
    pub features: Vec<Feature>,
    pub commits_total: u64,
    pub commits_with_refs: u64,
    pub commits_traced: u64,
    pub work_orders: Vec<WorkOrder>,
    pub commits_branch: Option<String>,
    pub commits_sha: Option<String>,
    pub commits_reported_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Feature {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub status: String,
    #[serde(default, skip_serializing)]
    pub traced: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkOrder {
    pub id: String,
    pub status: String,
    pub assigned_to: Option<String>,
    pub created_at: Option<String>,
    pub claimed_at: Option<String>,
    pub completed_at: Option<String>,
}

/// A feature as the graph returns it, before knowing whether it is traced.
#[derive(Debug, Clone, Deserialize)]
pub struct FeatureRow {
    #[serde(flatten)]
    pub feature: Feature,
    pub links: Vec<String>,
    pub governed: bool,
}

/// A feature is traced when the Feature Tree reaches one with governed code within `max_depth` hops.
#[must_use]
pub fn traced_features(rows: Vec<FeatureRow>, max_depth: usize) -> Vec<Feature> {
    let links: HashMap<&str, &[String]> = rows
        .iter()
        .map(|r| (r.feature.id.as_str(), r.links.as_slice()))
        .collect();
    let mut reached: HashSet<&str> = rows
        .iter()
        .filter(|r| r.governed)
        .map(|r| r.feature.id.as_str())
        .collect();
    let mut frontier: Vec<&str> = reached.iter().copied().collect();
    for _ in 0..max_depth {
        frontier = frontier
            .iter()
            .flat_map(|id| links.get(id).copied().unwrap_or_default())
            .map(String::as_str)
            .filter(|&id| reached.insert(id))
            .collect();
    }
    let traced: Vec<bool> = rows
        .iter()
        .map(|r| reached.contains(r.feature.id.as_str()))
        .collect();
    rows.into_iter()
        .zip(traced)
        .map(|(row, traced)| Feature {
            traced,
            ..row.feature
        })
        .collect()
}

/// JavaScript prints `100`, not `100.0`.
#[allow(
    clippy::ref_option,
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss
)]
fn js_number<S: Serializer>(value: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error> {
    match *value {
        Some(n) if n.fract() == 0.0 && n.abs() < 9e15 => serializer.serialize_i64(n as i64),
        Some(n) => serializer.serialize_f64(n),
        None => serializer.serialize_none(),
    }
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn js_float<S: Serializer>(value: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    js_number(&Some(*value), serializer)
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unmeasured {
    MissingClaim,
    MissingCompletion,
    InvalidTimestamp,
    NegativeDuration,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnmeasuredOrder {
    pub id: String,
    pub status: String,
    pub reason: Unmeasured,
    pub claimed_at: Option<String>,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlowOrder {
    pub id: String,
    pub claimed_at: String,
    pub completed_at: String,
    #[serde(serialize_with = "js_float")]
    pub resolution_hours: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Slowest {
    pub threshold_hours: u32,
    pub total: usize,
    pub items: Vec<SlowOrder>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnmeasuredList {
    pub total: usize,
    pub work_orders: Vec<UnmeasuredOrder>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Efficiency {
    pub completed_work_orders: usize,
    pub measured_work_orders: usize,
    #[serde(serialize_with = "js_number")]
    pub avg_resolution_hours: Option<f64>,
    #[serde(serialize_with = "js_number")]
    pub median_resolution_hours: Option<f64>,
    #[serde(serialize_with = "js_number")]
    pub p90_resolution_hours: Option<f64>,
    #[serde(serialize_with = "js_number")]
    pub max_resolution_hours: Option<f64>,
    pub slowest: Slowest,
    pub unmeasured: UnmeasuredList,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Integrity {
    pub governed_total: u64,
    pub governed_synced: u64,
    #[serde(serialize_with = "js_number")]
    pub synced_percent: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct KindBreakdown {
    pub kind: &'static str,
    pub total: usize,
    pub traced: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitsWindow {
    pub branch: Option<String>,
    pub sha: Option<String>,
    #[serde(rename = "reportedAt")]
    pub reported_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Traceability {
    pub features_total: usize,
    pub features_traced: usize,
    pub orphan_features: Vec<Feature>,
    #[serde(serialize_with = "js_number")]
    pub feature_percent: Option<f64>,
    pub features_by_kind: Vec<KindBreakdown>,
    pub commits_total: u64,
    pub commits_with_refs: u64,
    pub commits_traced: u64,
    #[serde(serialize_with = "js_number")]
    pub commit_percent: Option<f64>,
    pub commits_window: CommitsWindow,
    pub untraced_commits: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingQueue {
    pub total: usize,
    pub unassigned: usize,
    pub oldest_days: Option<i64>,
    pub over7_days: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    pub agent_human_efficiency: Efficiency,
    pub system_integrity: Integrity,
    pub traceability: Traceability,
    pub pending_queue: PendingQueue,
    pub capacities: Capacities,
}

/// `Math.round` to the given factor (10 for one decimal).
fn round(value: f64, factor: f64) -> f64 {
    (value * factor + 0.5).floor() / factor
}

#[allow(clippy::cast_precision_loss)]
fn percent(numerator: u64, denominator: u64) -> Option<f64> {
    (denominator != 0).then(|| round(numerator as f64 / denominator as f64 * 100.0, 10.0))
}

/// The forms of `Date.parse` that the platform writes; a time without offset is read as UTC.
fn parse_millis(text: &str) -> Option<i64> {
    if let Ok(at) = DateTime::parse_from_rfc3339(text) {
        return Some(at.timestamp_millis());
    }
    let naive = NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f")
        .ok()
        .or_else(|| {
            NaiveDate::parse_from_str(text, "%Y-%m-%d")
                .ok()?
                .and_hms_opt(0, 0, 0)
        })?;
    Some(naive.and_utc().timestamp_millis())
}

/// Whole days since `created_at`; a future date is 0.
#[must_use]
pub fn age_days(created_at: Option<&str>, now: DateTime<Utc>) -> Option<i64> {
    let created = parse_millis(created_at?)?;
    Some((now.timestamp_millis() - created).max(0) / MS_PER_DAY)
}

struct Measured<'a> {
    id: &'a str,
    claimed_at: &'a str,
    completed_at: &'a str,
    hours: f64,
}

#[allow(clippy::cast_precision_loss)]
fn measure(wo: &WorkOrder) -> Result<Measured<'_>, Unmeasured> {
    let given = |at: &'_ Option<String>| at.as_deref().filter(|s| !s.is_empty()).map(str::len);
    given(&wo.claimed_at).ok_or(Unmeasured::MissingClaim)?;
    given(&wo.completed_at).ok_or(Unmeasured::MissingCompletion)?;
    let claimed_at = wo.claimed_at.as_deref().unwrap_or_default();
    let completed_at = wo.completed_at.as_deref().unwrap_or_default();
    let (Some(claimed), Some(completed)) = (parse_millis(claimed_at), parse_millis(completed_at))
    else {
        return Err(Unmeasured::InvalidTimestamp);
    };
    let hours = (completed - claimed) as f64 / 3_600_000.0;
    if hours < 0.0 {
        return Err(Unmeasured::NegativeDuration);
    }
    Ok(Measured {
        id: &wo.id,
        claimed_at,
        completed_at,
        hours,
    })
}

/// Linear-interpolated percentile (R-7) of a non-empty ascending list.
#[allow(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss
)]
fn percentile(ascending: &[f64], fraction: f64) -> f64 {
    let rank = (ascending.len() - 1) as f64 * fraction;
    let low = ascending[rank.floor() as usize];
    let high = ascending[rank.ceil() as usize];
    low + (high - low) * (rank - rank.floor())
}

#[allow(clippy::cast_precision_loss)]
fn efficiency(work_orders: &[WorkOrder]) -> Efficiency {
    let completed: Vec<&WorkOrder> = work_orders
        .iter()
        .filter(|wo| matches!(wo.status.as_str(), "done" | "out_of_sync"))
        .collect();
    let mut measured = Vec::new();
    let mut unmeasured = Vec::new();
    for wo in &completed {
        match measure(wo) {
            Ok(order) => measured.push(order),
            Err(reason) => unmeasured.push(UnmeasuredOrder {
                id: wo.id.clone(),
                status: wo.status.clone(),
                reason,
                claimed_at: wo.claimed_at.clone(),
                completed_at: wo.completed_at.clone(),
            }),
        }
    }
    unmeasured.sort_by(|a, b| a.id.cmp(&b.id));
    let total_hours: f64 = measured.iter().map(|m| m.hours).sum();
    let mut ascending: Vec<f64> = measured.iter().map(|m| m.hours).collect();
    ascending.sort_by(f64::total_cmp);
    let of =
        |fraction| (!ascending.is_empty()).then(|| round(percentile(&ascending, fraction), 100.0));
    measured.sort_by(|a, b| b.hours.total_cmp(&a.hours).then_with(|| a.id.cmp(b.id)));
    let threshold = f64::from(SLOW_RESOLUTION_HOURS);
    let slow = measured.iter().filter(|m| m.hours > threshold).count();
    let items = measured
        .iter()
        .take(slow.min(SLOW_RESOLUTION_ITEMS))
        .map(|m| SlowOrder {
            id: m.id.to_owned(),
            claimed_at: m.claimed_at.to_owned(),
            completed_at: m.completed_at.to_owned(),
            resolution_hours: round(m.hours, 100.0),
        })
        .collect();

    Efficiency {
        completed_work_orders: completed.len(),
        measured_work_orders: measured.len(),
        avg_resolution_hours: (!measured.is_empty())
            .then(|| round(total_hours / measured.len() as f64, 100.0)),
        // The median is the percentile 50.
        median_resolution_hours: of(0.5),
        p90_resolution_hours: of(0.9),
        max_resolution_hours: measured.first().map(|m| round(m.hours, 100.0)),
        slowest: Slowest {
            threshold_hours: SLOW_RESOLUTION_HOURS,
            total: slow,
            items,
        },
        unmeasured: UnmeasuredList {
            total: unmeasured.len(),
            work_orders: unmeasured,
        },
    }
}

fn pending_queue(work_orders: &[WorkOrder], now: DateTime<Utc>) -> PendingQueue {
    let pending: Vec<&WorkOrder> = work_orders
        .iter()
        .filter(|wo| wo.status == "pending")
        .collect();
    let ages: Vec<i64> = pending
        .iter()
        .filter_map(|wo| age_days(wo.created_at.as_deref(), now))
        .collect();
    PendingQueue {
        total: pending.len(),
        unassigned: pending
            .iter()
            .filter(|wo| wo.assigned_to.as_deref().is_none_or(str::is_empty))
            .count(),
        oldest_days: ages.iter().copied().max(),
        over7_days: ages.iter().filter(|&&age| age > STALE_PENDING_DAYS).count(),
    }
}

/// `untraced` is the graph's own answer, passed through.
#[must_use]
pub fn compute(raw: &Raw, untraced: Value, docs: &[ParsedDoc], now: DateTime<Utc>) -> Metrics {
    let tree = |f: &&Feature| matches!(f.kind.as_str(), "MRD" | "PRD" | "FR");
    let features_total = raw.features.iter().filter(tree).count();
    let orphans: Vec<Feature> = raw
        .features
        .iter()
        .filter(tree)
        .filter(|f| !f.traced)
        .cloned()
        .collect();
    let features_traced = features_total - orphans.len();
    let features_by_kind = ["MRD", "PRD", "FR", "BC"]
        .into_iter()
        .filter_map(|kind| {
            let of_kind = || raw.features.iter().filter(move |f| f.kind == kind);
            let total = of_kind().count();
            let traced = of_kind().filter(|f| f.traced).count();
            (total > 0).then_some(KindBreakdown {
                kind,
                total,
                traced,
            })
        })
        .collect();

    Metrics {
        agent_human_efficiency: efficiency(&raw.work_orders),
        system_integrity: Integrity {
            governed_total: raw.governed_total,
            governed_synced: raw.governed_synced,
            synced_percent: percent(raw.governed_synced, raw.governed_total),
        },
        traceability: Traceability {
            features_total,
            features_traced,
            feature_percent: percent(features_traced as u64, features_total as u64),
            orphan_features: orphans,
            features_by_kind,
            commits_total: raw.commits_total,
            commits_with_refs: raw.commits_with_refs,
            commits_traced: raw.commits_traced,
            commit_percent: percent(raw.commits_traced, raw.commits_total),
            commits_window: CommitsWindow {
                branch: raw.commits_branch.clone(),
                sha: raw.commits_sha.clone(),
                reported_at: raw.commits_reported_at.clone(),
            },
            untraced_commits: untraced,
        },
        pending_queue: pending_queue(&raw.work_orders, now),
        capacities: compute_capacities(docs, now.date_naive()),
    }
}
