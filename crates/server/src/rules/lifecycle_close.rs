//! Whether a Feature can be closed (`lifecycle/close.ts`).

use serde::{Deserialize, Serialize};

use super::drift::{Issue, Severity};
use super::frontmatter_document::ParsedDoc;

#[derive(Debug, Clone, Serialize)]
pub struct Check {
    pub name: &'static str,
    pub ok: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Readiness {
    pub feature_id: String,
    pub ready: bool,
    pub checks: Vec<Check>,
}

/// The checks a forced close may skip. The other two can never be named.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Bypassable {
    BlueprintsHaveWorkOrders,
    WorkOrdersDone,
    ProjectClean,
}

impl Bypassable {
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::BlueprintsHaveWorkOrders => "blueprints_have_work_orders",
            Self::WorkOrdersDone => "work_orders_done",
            Self::ProjectClean => "project_clean",
        }
    }
}

fn check(name: &'static str, ok: bool, pass: String, fail: impl FnOnce() -> String) -> Check {
    let detail = if ok { pass } else { fail() };
    Check { name, ok, detail }
}

/// The five checks, from the documents and a refresh report: its issues and how many documents it
/// could not read.
#[must_use]
pub fn evaluate_readiness(
    docs: &[ParsedDoc],
    feature_id: &str,
    issues: &[Issue],
    invalid_documents: usize,
) -> Readiness {
    let feature = docs.iter().find(|d| d.node.id == feature_id);
    let exists = feature.is_some_and(|f| f.node.label == "Feature");
    let status = feature.map_or("unknown", |f| f.node.status.as_str());
    let approved = exists && matches!(status, "approved" | "closed");

    let mut blueprints: Vec<(&str, Vec<&ParsedDoc>)> = Vec::new();
    for blueprint in docs
        .iter()
        .filter(|d| exists && d.node.label == "Blueprint" && d.points_to("ARCHITECTS", feature_id))
    {
        let id = blueprint.node.id.as_str();
        if blueprints.iter().any(|(known, _)| *known == id) {
            continue;
        }
        let work_orders = docs
            .iter()
            .filter(|d| d.node.label == "WorkOrder" && d.points_to("IMPLEMENTS", id))
            .collect();
        blueprints.push((id, work_orders));
    }
    let without: Vec<&str> = blueprints
        .iter()
        .filter(|(_, work_orders)| work_orders.is_empty())
        .map(|(id, _)| *id)
        .collect();
    let pending: Vec<&str> = blueprints
        .iter()
        .flat_map(|(_, work_orders)| work_orders)
        .filter(|wo| wo.kind() == "WO" && !matches!(wo.text("status"), Some("done" | "archived")))
        .map(|wo| wo.node.id.as_str())
        .collect();
    let errors = issues
        .iter()
        .filter(|i| i.severity == Severity::Error)
        .count()
        + invalid_documents;

    let checks = vec![
        check(
            "feature_exists",
            exists,
            format!("{feature_id} is a Feature"),
            || format!("{feature_id} was not found or is not a Feature"),
        ),
        check(
            "feature_approved",
            approved,
            format!("{feature_id} is approved"),
            || format!("{feature_id} must be status \"approved\" (is \"{status}\")"),
        ),
        check(
            "blueprints_have_work_orders",
            without.is_empty(),
            "every blueprint architecting it has at least one work order".to_owned(),
            || format!("blueprint(s) without a work order: {}", without.join(", ")),
        ),
        check(
            "work_orders_done",
            pending.is_empty(),
            "all work orders implementing its blueprints are done".to_owned(),
            || format!("pending work order(s): {}", pending.join(", ")),
        ),
        check(
            "project_clean",
            errors == 0,
            "refresh reports 0 error-level issues".to_owned(),
            || format!("refresh reports {errors} error-level issue(s)/invalid document(s)"),
        ),
    ];
    Readiness {
        feature_id: feature_id.to_owned(),
        ready: checks.iter().all(|c| c.ok),
        checks,
    }
}

/// The failing checks split into those that still block and those `bypass` covers.
#[must_use]
pub fn split_failures<'a>(
    readiness: &'a Readiness,
    bypass: &[Bypassable],
) -> (Vec<&'a Check>, Vec<&'a Check>) {
    readiness
        .checks
        .iter()
        .filter(|c| !c.ok)
        .partition(|c| !bypass.iter().any(|b| b.name() == c.name))
}

/// The text a refused close carries.
#[must_use]
pub fn describe_failures(failures: &[&Check]) -> String {
    let texts: Vec<String> = failures
        .iter()
        .map(|c| format!("{}: {}", c.name, c.detail))
        .collect();
    texts.join("; ")
}
