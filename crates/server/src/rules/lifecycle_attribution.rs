//! Where a drift issue sits on the line, and what stops it (`sync/issue-attribution.ts`).

use serde::Serialize;

use super::drift::{Issue, IssueKind, Severity};
use super::frontmatter_document::ParsedDoc;
use super::lifecycle::{by_id, ById};
use super::lifecycle_station::{Andon, FeatureLine, LineBoard, Station};

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attribution {
    pub feature_ids: Vec<String>,
    pub blueprint_id: Option<String>,
    pub station: Option<Station>,
    /// Stops the line even though the issue is only a warning.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stops_line: bool,
}

fn architected_by(docs: &[ParsedDoc], blueprint: &str) -> Vec<String> {
    docs.iter()
        .find(|d| d.node.id == blueprint && d.node.label == "Blueprint")
        .into_iter()
        .flat_map(|d| &d.edges)
        .filter(|e| e.rel == "ARCHITECTS")
        .map(|e| e.to.clone())
        .collect()
}

fn informed_by(doc: &ParsedDoc) -> Vec<String> {
    let field = match doc.kind() {
        "FB" => "informs",
        "ART" => "provides_context_for",
        _ => return Vec::new(),
    };
    doc.list(field).map(str::to_owned).collect()
}

fn of_work_order(target: Option<&ParsedDoc>, docs: &[ParsedDoc], by_id: &ById) -> Attribution {
    let blueprints: Vec<&str> = target
        .filter(|wo| wo.kind() == "WO")
        .into_iter()
        .flat_map(|wo| wo.list("implements"))
        .filter(|id| by_id.get(id).is_some_and(|d| d.node.label == "Blueprint"))
        .collect();
    let mut feature_ids: Vec<String> = Vec::new();
    for feature in blueprints.iter().flat_map(|id| architected_by(docs, id)) {
        if !feature_ids.contains(&feature) {
            feature_ids.push(feature);
        }
    }
    Attribution {
        feature_ids,
        blueprint_id: blueprints.first().map(|id| (*id).to_owned()),
        station: Some(Station::Construccion),
        stops_line: false,
    }
}

/// An unknown kind, or a target that no longer resolves, attributes to nothing.
#[must_use]
pub fn attribute_issue(issue: &Issue, docs: &[ParsedDoc]) -> Attribution {
    let by_id = by_id(docs);
    let target = by_id.get(issue.node_id.as_str()).copied();
    let label = target.map(|d| d.node.label.as_str());
    let own = |station| Attribution {
        feature_ids: vec![issue.node_id.clone()],
        station: Some(station),
        ..Attribution::default()
    };
    let of_blueprint = |station| Attribution {
        feature_ids: architected_by(docs, &issue.node_id),
        blueprint_id: Some(issue.node_id.clone()),
        station: Some(station),
        stops_line: false,
    };
    match issue.kind {
        IssueKind::BrokenLink | IssueKind::InvalidLinkTarget
            if matches!(label, Some("Feedback" | "Artifact")) =>
        {
            Attribution {
                feature_ids: target.map(informed_by).unwrap_or_default(),
                station: Some(Station::Entrada),
                ..Attribution::default()
            }
        }
        IssueKind::FeatureWithoutBlueprint if label == Some("Feature") => Attribution {
            stops_line: true,
            ..own(Station::DisenoTecnico)
        },
        IssueKind::BlueprintWithoutFeature
        | IssueKind::BlueprintChanged
        | IssueKind::ImpactsWarning
        | IssueKind::AwaitingCiReport => of_blueprint(Station::DisenoTecnico),
        IssueKind::FeatureChanged => own(Station::Producto),
        IssueKind::LifecycleViolation if label == Some("Feature") => own(Station::Producto),
        IssueKind::CodeOutOfSync => of_blueprint(Station::Construccion),
        IssueKind::WorkOrderOutOfSync => of_work_order(target, docs, &by_id),
        _ => Attribution::default(),
    }
}

fn mark(line: FeatureLine, earliest: &[(&str, Station)]) -> FeatureLine {
    let found = earliest.iter().find(|(id, _)| *id == line.id);
    FeatureLine {
        andon_station: found.map(|(_, station)| *station).or(line.andon_station),
        children: line
            .children
            .into_iter()
            .map(|child| mark(child, earliest))
            .collect(),
        ..line
    }
}

/// The earliest station with a stopping issue, per feature (nested rows too) and for the whole board.
#[must_use]
pub fn compute_andon(issues: &[(Severity, Attribution)], board: LineBoard) -> LineBoard {
    // In the order the features first appear, which settles ties.
    let mut earliest: Vec<(&str, Station)> = Vec::new();
    for (severity, attribution) in issues {
        let Some(station) = attribution.station else {
            continue;
        };
        if *severity != Severity::Error && !attribution.stops_line {
            continue;
        }
        for feature in &attribution.feature_ids {
            match earliest.iter_mut().find(|(id, _)| id == feature) {
                Some((_, current)) => *current = station.min(*current),
                None => earliest.push((feature, station)),
            }
        }
    }

    LineBoard {
        features: board
            .features
            .into_iter()
            .map(|line| mark(line, &earliest))
            .collect(),
        // `min_by_key` keeps the first of equals.
        andon: earliest
            .iter()
            .min_by_key(|(_, station)| *station)
            .map(|(id, station)| Andon {
                feature_id: (*id).to_owned(),
                station: *station,
            }),
    }
}
