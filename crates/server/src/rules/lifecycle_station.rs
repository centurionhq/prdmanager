//! The seven stations of the line board (`lifecycle/station.ts`).

use std::collections::HashMap;

use serde::Serialize;

use super::frontmatter_document::ParsedDoc;
use super::lifecycle::{by_id, has_justification, is_architected, justifying};

/// In line order: an earlier station compares as smaller.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Station {
    Entrada,
    CasoNegocio,
    Producto,
    DisenoTecnico,
    Planificacion,
    Construccion,
    Entregado,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub done: usize,
    pub total: usize,
    pub stopped: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureLine {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub status: String,
    pub station: Station,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub andon_station: Option<Station>,
    pub progress: Progress,
    pub children: Vec<FeatureLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Andon {
    pub feature_id: String,
    pub station: Station,
}

#[derive(Debug, Clone, Serialize)]
pub struct LineBoard {
    pub features: Vec<FeatureLine>,
    pub andon: Option<Andon>,
}

fn reachable_work_orders<'a>(
    docs: &'a [ParsedDoc],
    feature: &'a str,
) -> impl Iterator<Item = &'a ParsedDoc> {
    docs.iter()
        .filter(move |d| d.node.label == "Blueprint" && d.points_to("ARCHITECTS", feature))
        .flat_map(move |blueprint| {
            docs.iter().filter(move |d| {
                d.node.label == "WorkOrder" && d.points_to("IMPLEMENTS", &blueprint.node.id)
            })
        })
}

fn progress_of(work_orders: &[&ParsedDoc]) -> Progress {
    let count = |statuses: &[&str]| {
        work_orders
            .iter()
            .filter(|wo| statuses.contains(&wo.node.status.as_str()))
            .count()
    };
    Progress {
        done: count(&["done", "archived"]),
        total: work_orders.len(),
        stopped: count(&["out_of_sync"]),
    }
}

/// The stations that the work orders decide, common to every row.
fn built_station(
    doc: &ParsedDoc,
    work_orders: &[&ParsedDoc],
    progress: Progress,
) -> Option<Station> {
    let status_in =
        |wo: &&ParsedDoc, statuses: &[&str]| statuses.contains(&wo.node.status.as_str());
    if doc.node.status == "closed" || (progress.total > 0 && progress.done == progress.total) {
        Some(Station::Entregado)
    } else if work_orders
        .iter()
        .any(|wo| status_in(wo, &["in_progress", "out_of_sync", "done", "archived"]))
    {
        Some(Station::Construccion)
    } else if progress.total > 0 && work_orders.iter().all(|wo| status_in(wo, &["pending"])) {
        Some(Station::Planificacion)
    } else {
        None
    }
}

fn line(
    doc: &ParsedDoc,
    station: Station,
    progress: Progress,
    children: Vec<FeatureLine>,
) -> FeatureLine {
    FeatureLine {
        id: doc.node.id.clone(),
        kind: doc.kind().to_owned(),
        title: doc.node.title.clone(),
        status: doc.node.status.clone(),
        station,
        andon_station: None,
        progress,
        children,
    }
}

fn feature_line(doc: &ParsedDoc, docs: &[ParsedDoc]) -> FeatureLine {
    let work_orders: Vec<&ParsedDoc> = reachable_work_orders(docs, &doc.node.id).collect();
    let progress = progress_of(&work_orders);
    let station = built_station(doc, &work_orders, progress).unwrap_or_else(|| {
        if doc.node.status == "approved" || is_architected(docs, &doc.node.id) {
            Station::DisenoTecnico
        } else if !has_justification(doc, docs) {
            Station::Entrada
        } else if doc.kind() == "BC" {
            Station::CasoNegocio
        } else {
            Station::Producto
        }
    });
    line(doc, station, progress, Vec::new())
}

/// A BC row moves with the PRDs and FRs it justifies.
fn business_case_line(bc: &ParsedDoc, prds: &[&ParsedDoc], docs: &[ParsedDoc]) -> FeatureLine {
    let work_orders: Vec<&ParsedDoc> = prds
        .iter()
        .flat_map(|prd| reachable_work_orders(docs, &prd.node.id))
        .collect();
    let progress = progress_of(&work_orders);
    let station = built_station(bc, &work_orders, progress).unwrap_or_else(|| {
        if prds.iter().any(|prd| is_architected(docs, &prd.node.id)) {
            Station::DisenoTecnico
        } else if prds.iter().any(|prd| prd.node.status == "approved") {
            Station::Producto
        } else if bc.node.status == "approved" || has_justification(bc, docs) {
            Station::CasoNegocio
        } else {
            Station::Entrada
        }
    });
    let children = prds.iter().map(|prd| feature_line(prd, docs)).collect();
    line(bc, station, progress, children)
}

/// One row per initiative: a PRD or FR justified by a BC nests under it. The andon is not computed here.
#[must_use]
pub fn derive_line_board(docs: &[ParsedDoc]) -> LineBoard {
    let by_id = by_id(docs);
    let features = || docs.iter().filter(|d| d.node.label == "Feature");
    let parent = |doc: &ParsedDoc| {
        matches!(doc.kind(), "PRD" | "FR")
            .then(|| justifying(doc, "BC", &by_id))
            .flatten()
    };
    let mut nested: HashMap<&str, Vec<&ParsedDoc>> = HashMap::new();
    for doc in features() {
        if let Some(bc) = parent(doc) {
            nested.entry(&bc.node.id).or_default().push(doc);
        }
    }
    let rows = features()
        .filter(|doc| parent(doc).is_none())
        .map(|doc| {
            if doc.kind() == "BC" {
                let prds = nested
                    .get(doc.node.id.as_str())
                    .map_or(&[][..], Vec::as_slice);
                business_case_line(doc, prds, docs)
            } else {
                feature_line(doc, docs)
            }
        })
        .collect();
    LineBoard {
        features: rows,
        andon: None,
    }
}
