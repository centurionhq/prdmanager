//! The fields of `@prdm/core`'s `ParsedDoc` that the drift, closure, metrics and triage rules read.
//! It deserializes from the JSON of a `ParsedDoc`; unknown fields are ignored.

use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Doc {
    pub node: Node,
    #[serde(default)]
    pub edges: Vec<Edge>,
    pub frontmatter: Front,
    #[serde(default)]
    pub deprecations: Vec<Deprecation>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Node {
    pub id: String,
    /// `Feature`, `Blueprint`, `WorkOrder`, `Artifact` or `Feedback`.
    pub label: String,
    /// `MRD`, `PRD`, `FR`, `BC`, `SDD`, `ADR`, `WO`, `ART` or `FB`.
    pub kind: String,
    pub title: String,
    pub body: String,
    pub status: String,
    pub source_path: String,
    pub created_at: Option<String>,
    pub content_hash: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Edge {
    pub to: String,
    #[serde(rename = "type")]
    pub rel: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Front {
    /// As written: absent in documents that rely on the default of their label.
    pub status: Option<String>,
    pub informs: Vec<String>,
    pub justified_by: Option<Vec<String>>,
    pub implements: Vec<String>,
    pub blueprint_hashes: BTreeMap<String, String>,
    pub resolved_by: Vec<String>,
    pub commit_evidence: Option<String>,
    pub root: Option<bool>,
    pub duplicate_of: Option<String>,
    pub dismiss_reason: Option<String>,
    pub close_reason: Option<String>,
    pub closed_by: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Deprecation {
    pub field: String,
    pub replacement: String,
}

impl Doc {
    #[must_use]
    pub fn id(&self) -> &str {
        &self.node.id
    }

    #[must_use]
    pub fn is_work_order(&self) -> bool {
        self.node.kind == "WO"
    }

    /// Whether this is a blueprint that architects `feature_id`.
    #[must_use]
    pub fn architects(&self, feature_id: &str) -> bool {
        self.node.label == "Blueprint"
            && self
                .edges
                .iter()
                .any(|e| e.rel == "ARCHITECTS" && e.to == feature_id)
    }
}
