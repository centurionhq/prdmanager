//! The closure gate of `lifecycle/close.ts`: whether a Feature can be closed, and what a forced close
//! may skip. Pure: the caller scans, runs the drift report and writes.

use super::drift_doc::Doc;
use serde::{Deserialize, Serialize};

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

fn check(name: &'static str, ok: bool, yes: String, no: String) -> Check {
    let detail = if ok { yes } else { no };
    Check { name, ok, detail }
}

/// `errors` counts the error-level issues of a dry-run report plus its unreadable documents.
#[must_use]
pub fn evaluate(docs: &[Doc], feature_id: &str, errors: usize) -> Readiness {
    let feature = docs.iter().find(|d| d.id() == feature_id);
    let exists = feature.is_some_and(|f| f.node.label == "Feature");
    let status = feature.map_or("unknown", |f| f.node.status.as_str());
    let approved = exists && matches!(status, "approved" | "closed");

    let mut without = Vec::new();
    let mut pending = Vec::new();
    for blueprint in docs.iter().filter(|d| exists && d.architects(feature_id)) {
        let orders: Vec<&Doc> = docs
            .iter()
            .filter(|d| {
                d.node.label == "WorkOrder"
                    && d.edges
                        .iter()
                        .any(|e| e.rel == "IMPLEMENTS" && e.to == blueprint.id())
            })
            .collect();
        if orders.is_empty() {
            without.push(blueprint.id());
        }
        // An archived work order is as resolved as a done one.
        pending.extend(
            orders
                .iter()
                .filter(|wo| {
                    wo.is_work_order() && !matches!(wo.node.status.as_str(), "done" | "archived")
                })
                .map(|wo| wo.id()),
        );
    }

    let checks = vec![
        check(
            "feature_exists",
            exists,
            format!("{feature_id} is a Feature"),
            format!("{feature_id} was not found or is not a Feature"),
        ),
        check(
            "feature_approved",
            approved,
            format!("{feature_id} is approved"),
            format!("{feature_id} must be status \"approved\" (is \"{status}\")"),
        ),
        check(
            "blueprints_have_work_orders",
            without.is_empty(),
            "every blueprint architecting it has at least one work order".to_owned(),
            format!("blueprint(s) without a work order: {}", without.join(", ")),
        ),
        check(
            "work_orders_done",
            pending.is_empty(),
            "all work orders implementing its blueprints are done".to_owned(),
            format!("pending work order(s): {}", pending.join(", ")),
        ),
        check(
            "project_clean",
            errors == 0,
            "refresh reports 0 error-level issues".to_owned(),
            format!("refresh reports {errors} error-level issue(s)/invalid document(s)"),
        ),
    ];
    Readiness {
        feature_id: feature_id.to_owned(),
        ready: checks.iter().all(|c| c.ok),
        checks,
    }
}

/// `name: detail` of the given checks, as the error messages list them.
#[must_use]
pub fn describe<'a>(checks: impl IntoIterator<Item = &'a Check>) -> String {
    let lines: Vec<String> = checks
        .into_iter()
        .map(|c| format!("{}: {}", c.name, c.detail))
        .collect();
    lines.join("; ")
}

/// What a forced close may skip. Existence and approval of the feature are not here on purpose.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Bypassable {
    BlueprintsHaveWorkOrders,
    WorkOrdersDone,
    ProjectClean,
}

impl Bypassable {
    fn name(self) -> &'static str {
        match self {
            Self::BlueprintsHaveWorkOrders => "blueprints_have_work_orders",
            Self::WorkOrdersDone => "work_orders_done",
            Self::ProjectClean => "project_clean",
        }
    }
}

/// The failing checks of a forced close, split into those that still block and those it skips.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Forced {
    pub blocking: Vec<Check>,
    pub bypassed: Vec<Check>,
}

#[must_use]
pub fn force(readiness: &Readiness, bypass: &[Bypassable]) -> Forced {
    let (bypassed, blocking) = readiness
        .checks
        .iter()
        .filter(|c| !c.ok)
        .cloned()
        .partition(|c| bypass.iter().any(|b| b.name() == c.name));
    Forced { blocking, bypassed }
}
