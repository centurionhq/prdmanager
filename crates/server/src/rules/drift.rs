//! `detectDrift` and `acknowledge` of `sync/monitor.ts`, ported (SDD-178). Pure.
//!
//! The lifecycle violations of the report are those of [`check_lifecycle`] over [`Input::docs`].

use super::frontmatter_document::ParsedDoc;
use super::lifecycle::{check_lifecycle, Grandfathered, Mode};
pub use super::validate_issue::Severity;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Debug, Clone, Deserialize)]
pub struct CodeRef {
    pub key: String,
    pub path: String,
    pub symbol: Option<String>,
    /// `None` when the declared code does not resolve.
    pub hash: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Baseline {
    pub version: u8,
    pub docs: BTreeMap<String, String>,
    pub governs: BTreeMap<String, BTreeMap<String, Option<String>>>,
}

/// A `CommitInfo`: drift reads the sha, the refs and the files; the graph gets it whole.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Commit {
    pub sha: String,
    pub parents: Vec<String>,
    pub author: String,
    pub date: String,
    pub subject: String,
    pub refs: Vec<String>,
    pub files: Vec<String>,
    /// `baseline` or `preview`, when the commit is asked for by its sha.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trust: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GovernWarning {
    pub blueprint_id: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Input {
    pub docs: Vec<ParsedDoc>,
    /// Per blueprint, in the order the report lists them.
    pub governed: Vec<(String, Vec<CodeRef>)>,
    pub govern_warnings: Vec<GovernWarning>,
    pub baseline: Baseline,
    pub commits: Vec<Commit>,
    pub dirty: HashSet<String>,
    /// The documents exempt from the lifecycle rules.
    pub grandfathered: Vec<Grandfathered>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueKind {
    BrokenLink,
    InvalidLinkTarget,
    FeatureChanged,
    BlueprintChanged,
    CodeOutOfSync,
    WorkOrderOutOfSync,
    StatusWriteFailed,
    ImpactsWarning,
    DeprecatedField,
    LifecycleViolation,
    AwaitingCiReport,
    LandedButOpen,
    FeatureWithoutBlueprint,
    BlueprintWithoutFeature,
    /// A kind this code does not know: it attributes to nothing.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub kind: IssueKind,
    pub severity: Severity,
    pub node_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_impacts_paths_additions: Option<Vec<String>>,
}

impl Issue {
    pub(crate) fn new(kind: IssueKind, severity: Severity, node_id: &str, message: String) -> Self {
        Self {
            kind,
            severity,
            node_id: node_id.to_owned(),
            target: None,
            message,
            suggested_impacts_paths_additions: None,
        }
    }

    fn about(mut self, target: &str) -> Self {
        self.target = Some(target.to_owned());
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Unchanged,
    New,
    ResolvedByCommit,
    CodeChanged,
    Missing,
    BlueprintChanged,
    FeatureChanged,
}

impl Reason {
    fn name(self) -> &'static str {
        match self {
            Self::Unchanged => "unchanged",
            Self::New => "new",
            Self::ResolvedByCommit => "resolved_by_commit",
            Self::CodeChanged => "code_changed",
            Self::Missing => "missing",
            Self::BlueprintChanged => "blueprint_changed",
            Self::FeatureChanged => "feature_changed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GovernedStatus {
    Synced,
    OutOfSync,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Governed {
    pub blueprint_id: String,
    pub key: String,
    pub path: String,
    pub symbol: Option<String>,
    pub status: GovernedStatus,
    pub reason: Reason,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkOrderUpdate {
    pub id: String,
    pub source_path: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewNeeded {
    pub blueprint_id: String,
    pub feature_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drift {
    pub governed: Vec<Governed>,
    pub review_needed: Vec<ReviewNeeded>,
    pub work_order_updates: Vec<WorkOrderUpdate>,
    pub issues: Vec<Issue>,
    pub baseline: Baseline,
}

fn expected_target(rel: &str) -> &'static [&'static str] {
    match rel {
        "EVOLVES_FROM" | "ARCHITECTS" | "PROVIDES_CONTEXT_FOR" | "INFORMS" => &["Feature"],
        "IMPLEMENTS" => &["Blueprint"],
        "JUSTIFIED_BY" => &["Feedback", "Artifact", "Feature"],
        _ => &[],
    }
}

/// The hash of a blueprint a work order was completed against.
fn blueprint_hash<'a>(wo: &'a ParsedDoc, blueprint_id: &str) -> Option<&'a str> {
    wo.frontmatter
        .get("blueprint_hashes")?
        .get(blueprint_id)?
        .as_str()
}

fn blueprint_hashes(wo: &ParsedDoc) -> BTreeMap<String, String> {
    let recorded = wo.frontmatter.get("blueprint_hashes");
    recorded
        .and_then(serde_json::Value::as_object)
        .into_iter()
        .flatten()
        .filter_map(|(id, hash)| Some((id.clone(), hash.as_str()?.to_owned())))
        .collect()
}

fn is_finished(wo: &ParsedDoc) -> bool {
    matches!(wo.node.status.as_str(), "done" | "out_of_sync")
}

struct Context<'a> {
    input: &'a Input,
    by_id: HashMap<&'a str, &'a ParsedDoc>,
    /// Current refs plus those only the baseline remembers, so vanished code is reported.
    governed: Vec<(&'a str, Vec<CodeRef>)>,
}

impl<'a> Context<'a> {
    fn new(input: &'a Input) -> Self {
        let governed = input
            .governed
            .iter()
            .map(|(bp, refs)| {
                let mut all = refs.clone();
                let remembered = input.baseline.governs.get(bp).into_iter().flatten();
                for (key, _) in remembered {
                    if refs.iter().any(|r| r.key == *key) {
                        continue;
                    }
                    let (path, symbol) = match key.split_once('#') {
                        Some((path, symbol)) => (path, Some(symbol.to_owned())),
                        None => (key.as_str(), None),
                    };
                    all.push(CodeRef {
                        key: key.clone(),
                        path: path.to_owned(),
                        symbol,
                        hash: None,
                    });
                }
                (bp.as_str(), all)
            })
            .collect();
        Self {
            input,
            by_id: input.docs.iter().map(|d| (d.id(), d)).collect(),
            governed,
        }
    }

    fn is_declared(&self, blueprint_id: &str, key: &str) -> bool {
        self.input
            .governed
            .iter()
            .any(|(bp, refs)| bp == blueprint_id && refs.iter().any(|r| r.key == key))
    }

    fn hash_of(&self, id: &str) -> Option<&str> {
        self.by_id.get(id).map(|d| d.node.content_hash.as_str())
    }

    fn changed(&self, id: &str) -> bool {
        let base = self.input.baseline.docs.get(id);
        base.is_some_and(|base| Some(base.as_str()) != self.hash_of(id))
    }

    fn is_blueprint(&self, id: &str) -> bool {
        self.by_id
            .get(id)
            .is_some_and(|d| d.node.label == "Blueprint")
    }

    fn work_orders(&self) -> impl Iterator<Item = &'a ParsedDoc> {
        self.input.docs.iter().filter(|d| d.is_work_order())
    }

    fn current_for(&self, wo: &ParsedDoc, blueprint_id: &str) -> bool {
        match blueprint_hash(wo, blueprint_id) {
            Some(recorded) => Some(recorded) == self.hash_of(blueprint_id),
            None => !self.changed(blueprint_id),
        }
    }

    /// An `out_of_sync` work order only recovers with the current hashes recorded.
    fn recorded_current(&self, wo: &ParsedDoc) -> bool {
        wo.list("implements")
            .filter(|bp| self.is_blueprint(bp))
            .all(|bp| blueprint_hash(wo, bp) == self.hash_of(bp))
    }

    fn is_stale(&self, wo: &ParsedDoc) -> bool {
        wo.list("implements")
            .any(|bp| self.is_blueprint(bp) && !self.current_for(wo, bp))
    }

    fn commit_covering(&self, path: &str) -> Option<&'a Commit> {
        if self.input.dirty.contains(path) {
            return None;
        }
        self.input
            .commits
            .iter()
            .find(|c| c.files.iter().any(|f| f == path))
    }

    fn referenced_by(wo: &ParsedDoc, latest: &Commit) -> bool {
        if latest.refs.iter().any(|r| r == wo.id()) {
            return true;
        }
        if wo.text("commit_evidence").is_some() {
            return false;
        }
        wo.list("resolved_by")
            .any(|sha| latest.sha.starts_with(sha) || sha.starts_with(&latest.sha))
    }

    /// Only a current work order of this very blueprint: what a change of its design needs.
    fn covered_by_own_blueprint(&self, path: &str, blueprint_id: &str) -> bool {
        self.commit_covering(path).is_some_and(|latest| {
            self.work_orders().any(|wo| {
                is_finished(wo)
                    && wo.list("implements").any(|bp| bp == blueprint_id)
                    && self.current_for(wo, blueprint_id)
                    && Self::referenced_by(wo, latest)
            })
        })
    }

    /// Shared coverage: a finished work order current for any blueprint that governs this path.
    fn covered_by_commit(&self, path: &str) -> bool {
        self.commit_covering(path).is_some_and(|latest| {
            self.work_orders().any(|wo| {
                is_finished(wo)
                    && Self::referenced_by(wo, latest)
                    && wo.list("implements").any(|bp| {
                        self.current_for(wo, bp)
                            && self
                                .governed
                                .iter()
                                .any(|(id, refs)| *id == bp && refs.iter().any(|r| r.path == path))
                    })
            })
        })
    }
}

#[must_use]
pub fn detect(input: &Input) -> Drift {
    let ctx = Context::new(input);
    let governed = evaluate_governed(&ctx);
    let work_order_updates = evaluate_work_orders(&ctx);
    let changed_features: Vec<&str> = input
        .docs
        .iter()
        .filter(|d| d.node.label == "Feature" && ctx.changed(d.id()))
        .map(ParsedDoc::id)
        .collect();
    let review_needed = input
        .docs
        .iter()
        .flat_map(|d| {
            d.edges
                .iter()
                .filter(|e| e.rel == "ARCHITECTS" && changed_features.contains(&e.to.as_str()))
                .map(|e| ReviewNeeded {
                    blueprint_id: d.id().to_owned(),
                    feature_id: e.to.clone(),
                })
        })
        .collect();
    let issues = collect_issues(&ctx, &governed, &work_order_updates, &changed_features);
    let baseline = reconcile_baseline(&ctx, &governed);
    Drift {
        governed,
        review_needed,
        work_order_updates,
        issues,
        baseline,
    }
}

fn evaluate_governed(ctx: &Context) -> Vec<Governed> {
    // Blueprints of a requirement that evolved: their code may now be legacy.
    let legacy: HashSet<&str> = ctx
        .input
        .docs
        .iter()
        .filter(|d| {
            d.edges.iter().any(|e| {
                e.rel == "ARCHITECTS"
                    && ctx.changed(&e.to)
                    && ctx
                        .by_id
                        .get(e.to.as_str())
                        .is_some_and(|f| f.node.label == "Feature")
            })
        })
        .map(ParsedDoc::id)
        .collect();
    let mut verdicts = Vec::new();
    for (blueprint_id, refs) in &ctx.governed {
        let blueprint_changed = ctx.changed(blueprint_id);
        let base = ctx.input.baseline.governs.get(*blueprint_id);
        for code in refs {
            let resolve = |covered: bool, failure: Reason| {
                if covered {
                    (GovernedStatus::Synced, Reason::ResolvedByCommit)
                } else {
                    (GovernedStatus::OutOfSync, failure)
                }
            };
            let shared = |failure| resolve(ctx.covered_by_commit(&code.path), failure);
            let (status, reason) = if code.hash.is_none() {
                shared(Reason::Missing)
            } else if blueprint_changed {
                resolve(
                    ctx.covered_by_own_blueprint(&code.path, blueprint_id),
                    Reason::BlueprintChanged,
                )
            } else if legacy.contains(blueprint_id) {
                (GovernedStatus::OutOfSync, Reason::FeatureChanged)
            } else {
                match base.and_then(|b| b.get(&code.key)) {
                    None => (GovernedStatus::Synced, Reason::New),
                    Some(known) if *known != code.hash => shared(Reason::CodeChanged),
                    Some(_) => (GovernedStatus::Synced, Reason::Unchanged),
                }
            };
            verdicts.push(Governed {
                blueprint_id: (*blueprint_id).to_owned(),
                key: code.key.clone(),
                path: code.path.clone(),
                symbol: code.symbol.clone(),
                status,
                reason,
            });
        }
    }
    verdicts
}

fn evaluate_work_orders(ctx: &Context) -> Vec<WorkOrderUpdate> {
    ctx.work_orders()
        .filter(|wo| is_finished(wo))
        .filter_map(|wo| {
            let from = wo.node.status.as_str();
            let stale = if from == "done" {
                ctx.is_stale(wo)
            } else {
                !ctx.recorded_current(wo)
            };
            let to = if stale { "out_of_sync" } else { "done" };
            (to != from).then(|| WorkOrderUpdate {
                id: wo.id().to_owned(),
                source_path: wo.node.source_path.clone(),
                from: from.to_owned(),
                to: to.to_owned(),
            })
        })
        .collect()
}

fn collect_issues(
    ctx: &Context,
    governed: &[Governed],
    updates: &[WorkOrderUpdate],
    changed_features: &[&str],
) -> Vec<Issue> {
    use IssueKind as Kind;
    use Severity::{Error, Warning};
    let docs = &ctx.input.docs;
    let mut issues = link_issues(ctx);
    issues.extend(changed_features.iter().map(|id| {
        let message =
            format!("{id} changed since its last acknowledged version; review its blueprints");
        Issue::new(Kind::FeatureChanged, Error, id, message)
    }));
    issues.extend(
        docs.iter()
            .filter(|d| d.node.label == "Blueprint" && ctx.changed(d.id()))
            .map(|d| {
                let message = format!("{} changed since its last acknowledged version", d.id());
                Issue::new(Kind::BlueprintChanged, Error, d.id(), message)
            }),
    );
    for g in governed
        .iter()
        .filter(|g| g.status == GovernedStatus::OutOfSync)
    {
        let (bp, key) = (g.blueprint_id.as_str(), g.key.as_str());
        // A pattern declared today that resolves to nothing is a declaration problem, not drift.
        let issue = if g.reason == Reason::Missing && ctx.is_declared(bp, key) {
            let message = format!("impacts_paths pattern \"{key}\" resolves to no file; narrow or remove the pattern (FR-006/SDD-072)");
            Issue::new(Kind::ImpactsWarning, Warning, bp, message)
        } else {
            let message = format!("{key} is out of sync with {bp} ({})", g.reason.name());
            Issue::new(Kind::CodeOutOfSync, Error, bp, message)
        };
        issues.push(issue.about(key));
    }
    issues.extend(
        ctx.work_orders()
            .filter(|wo| {
                let latest = updates.iter().rev().find(|u| u.id == wo.id());
                latest.map_or(wo.node.status.as_str(), |u| u.to.as_str()) == "out_of_sync"
            })
            .map(|wo| {
                let message = format!(
                    "{} was completed against an older version of its blueprint",
                    wo.id()
                );
                Issue::new(Kind::WorkOrderOutOfSync, Error, wo.id(), message)
            }),
    );
    issues.extend(ctx.input.govern_warnings.iter().map(|w| {
        Issue::new(
            Kind::ImpactsWarning,
            Warning,
            &w.blueprint_id,
            w.message.clone(),
        )
    }));
    for doc in docs {
        issues.extend(doc.deprecations.iter().map(|dep| {
            let message = format!(
                "{} uses deprecated field \"{}\"; use \"{}\" instead (run `prdm migrate docs`)",
                doc.id(),
                dep.field,
                dep.replacement
            );
            Issue::new(Kind::DeprecatedField, Warning, doc.id(), message)
        }));
    }
    issues.extend(check_lifecycle(docs, &ctx.input.grandfathered, Mode::Edit));
    issues.extend(landed_but_open(ctx));
    issues
}

/// One warning per open work order that a commit's `Refs:` already mention.
fn landed_but_open<'a>(ctx: &'a Context) -> impl Iterator<Item = Issue> + 'a {
    ctx.work_orders().filter_map(|wo| {
        let status = wo.node.status.as_str();
        if !matches!(status, "pending" | "in_progress") {
            return None;
        }
        let id = wo.id();
        let landed = ctx
            .input
            .commits
            .iter()
            .find(|c| c.refs.iter().any(|r| r == id))?;
        let sha = &landed.sha;
        let message =
            format!("{id} is {status} but commit {sha} already references it (Refs: {id})");
        Some(Issue::new(IssueKind::LandedButOpen, Severity::Warning, id, message).about(sha))
    })
}

fn link_issues(ctx: &Context) -> Vec<Issue> {
    let mut issues = Vec::new();
    for doc in &ctx.input.docs {
        let id = doc.id();
        for edge in &doc.edges {
            let (to, rel) = (edge.to.as_str(), edge.rel.as_str());
            let expected = expected_target(rel);
            let (kind, message) = match ctx.by_id.get(to) {
                None => (
                    IssueKind::BrokenLink,
                    format!("{id} links to missing {to} ({rel})"),
                ),
                Some(target) if !expected.contains(&target.node.label.as_str()) => (
                    IssueKind::InvalidLinkTarget,
                    format!(
                        "{rel} from {id} must target a {}, got {}",
                        expected.join(" or "),
                        target.node.label
                    ),
                ),
                Some(_) => continue,
            };
            issues.push(Issue::new(kind, Severity::Error, id, message).about(to));
        }
    }
    issues
}

/// Acknowledges never-seen documents and code, advances what a work order commit resolved, keeps
/// vanished refs that are still unresolved and prunes what no longer exists.
fn reconcile_baseline(ctx: &Context, states: &[Governed]) -> Baseline {
    let input = ctx.input;
    let docs: BTreeMap<String, String> = input
        .docs
        .iter()
        .map(|d| {
            let known = input
                .baseline
                .docs
                .get(d.id())
                .unwrap_or(&d.node.content_hash);
            (d.id().to_owned(), known.clone())
        })
        .collect();
    let mut governs = BTreeMap::new();
    for (blueprint_id, refs) in &ctx.governed {
        if docs.get(*blueprint_id).is_none_or(String::is_empty) {
            continue;
        }
        let previous = input.baseline.governs.get(*blueprint_id);
        let mut entries = BTreeMap::new();
        for code in refs {
            let resolved = states.iter().any(|s| {
                s.blueprint_id == *blueprint_id
                    && s.key == code.key
                    && s.reason == Reason::ResolvedByCommit
            });
            let hash = if resolved {
                if code.hash.is_none() {
                    continue;
                }
                code.hash.clone()
            } else {
                previous
                    .and_then(|p| p.get(&code.key))
                    .map_or_else(|| code.hash.clone(), Clone::clone)
            };
            entries.insert(code.key.clone(), hash);
        }
        governs.insert((*blueprint_id).to_owned(), entries);
    }
    Baseline {
        version: 1,
        docs,
        governs,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkOrderHashUpdate {
    pub id: String,
    pub source_path: String,
    pub blueprint_hashes: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscardedKey {
    pub blueprint_id: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Acknowledged {
    pub baseline: Baseline,
    pub work_order_hash_updates: Vec<WorkOrderHashUpdate>,
    /// Baseline keys that the current `impacts_paths` no longer resolve, dropped by this.
    pub discarded_keys: Vec<DiscardedKey>,
}

/// Accepts the current state of one document, or of `"all"`.
///
/// # Errors
/// If the target does not exist or is a work order that is not finished.
pub fn acknowledge(input: &Input, target: &str) -> Result<Acknowledged, String> {
    let ctx = Context::new(input);
    let all = target == "all";
    let target_doc = ctx.by_id.get(target).copied();
    if !all && target_doc.is_none() {
        return Err(format!("unknown acknowledge target: {target}"));
    }
    if let Some(wo) = target_doc.filter(|d| d.is_work_order() && !is_finished(d)) {
        return Err(format!(
            "{target} is {}; only done or out_of_sync work orders can be acknowledged",
            wo.node.status
        ));
    }

    let mut baseline = detect(input).baseline;
    let doc_ids: Vec<&str> = if all {
        input.docs.iter().map(ParsedDoc::id).collect()
    } else {
        vec![target]
    };
    for id in doc_ids {
        let hash = ctx.hash_of(id).unwrap_or_default();
        baseline.docs.insert(id.to_owned(), hash.to_owned());
    }
    let blueprint_ids: Vec<&str> = if all {
        let ids = input.governed.iter().map(|(bp, _)| bp.as_str());
        ids.filter(|id| ctx.by_id.contains_key(id)).collect()
    } else if ctx.is_blueprint(target) {
        vec![target]
    } else {
        Vec::new()
    };
    for bp in &blueprint_ids {
        let refs = input.governed.iter().find(|(id, _)| id == bp);
        let refs = refs.into_iter().flat_map(|(_, refs)| refs);
        let entries = refs.map(|r| (r.key.clone(), r.hash.clone())).collect();
        baseline.governs.insert((*bp).to_owned(), entries);
    }

    let work_orders: Vec<&ParsedDoc> = if all {
        ctx.work_orders().filter(|wo| is_finished(wo)).collect()
    } else {
        target_doc
            .into_iter()
            .filter(|d| d.is_work_order())
            .collect()
    };
    let work_order_hash_updates = work_orders
        .into_iter()
        .filter_map(|wo| {
            let blueprints: Vec<_> = wo
                .list("implements")
                .filter(|bp| ctx.is_blueprint(bp))
                .collect();
            if blueprints.is_empty() {
                return None;
            }
            let mut blueprint_hashes = blueprint_hashes(wo);
            for bp in blueprints {
                let hash = ctx.hash_of(bp).unwrap_or_default();
                blueprint_hashes.insert(bp.to_owned(), hash.to_owned());
            }
            Some(WorkOrderHashUpdate {
                id: wo.id().to_owned(),
                source_path: wo.node.source_path.clone(),
                blueprint_hashes,
            })
        })
        .collect();

    let discarded_keys = blueprint_ids
        .iter()
        .flat_map(|bp| {
            let keys = input.baseline.governs.get(*bp).into_iter().flatten();
            keys.filter(|(key, _)| !ctx.is_declared(bp, key))
                .map(|(key, _)| DiscardedKey {
                    blueprint_id: (*bp).to_owned(),
                    key: key.clone(),
                })
        })
        .collect();

    Ok(Acknowledged {
        baseline,
        work_order_hash_updates,
        discarded_keys,
    })
}
