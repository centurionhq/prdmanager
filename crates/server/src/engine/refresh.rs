//! Scan, drift input and the refresh report.

use std::collections::HashSet;

use serde::Serialize;
use serde_json::{Map, Value};
use sqlx::PgConnection;

use super::{EngineTx, Project};
use crate::{
    rules::{
        drift::{self, Governed, Input, Issue, IssueKind, Severity, WorkOrderUpdate},
        drift_glob::is_governed_path,
        frontmatter_document::{ParseError, ParsedDoc},
        frontmatter_hash::sha256_hex,
        frontmatter_js::stringify,
        scan::{scan_contents, ScanResult},
    },
    store::{code_state, counters, documents, StoreError},
};

/// A governed ref of the report, with the hash it was judged by.
#[derive(Debug, Clone, Serialize)]
pub struct GovernedRef {
    #[serde(flatten)]
    pub governed: Governed,
    pub hash: Option<String>,
}

/// Node reads it back from `project_code_state.last_report`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshReport {
    pub documents: usize,
    pub errors: Vec<ParseError>,
    pub issues: Vec<Issue>,
    pub governed: Vec<GovernedRef>,
    pub work_order_updates: Vec<WorkOrderUpdate>,
    pub baseline_written: bool,
    pub has_blocking_issues: bool,
}

/// The published documents, parsed, and every id taken: by a document in any state or by a counter.
///
/// # Errors
/// If the database fails.
pub async fn scan(conn: &mut PgConnection, project: &Project) -> Result<ScanResult, StoreError> {
    let rows = documents::list(conn, project.id).await?;
    // Parsing every document takes hundreds of milliseconds: on a worker of the runtime it would stall
    // the other requests queued on it.
    let mut scan = tokio::task::spawn_blocking(move || {
        let published = rows
            .iter()
            .filter(|row| row.workflow_state == "published")
            .filter_map(|row| Some((row.source_path.as_str(), row.published_raw.as_deref()?)));
        let mut scan = scan_contents(published);
        scan.ids.extend(rows.iter().map(|row| row.doc_id.clone()));
        scan
    })
    .await
    .map_err(|error| StoreError::Refused(format!("scan failed: {error}")))?;
    scan.ids.extend(counters::last_ids(conn, project.id).await?);
    let mut seen = HashSet::new();
    scan.ids.retain(|id| seen.insert(id.clone()));
    Ok(scan)
}

/// What drift judges. The refs of the blueprints in `excluded` are left out.
///
/// # Errors
/// If the database fails.
#[allow(clippy::implicit_hasher)]
pub async fn drift_input(
    conn: &mut PgConnection,
    project: &Project,
    docs: Vec<ParsedDoc>,
    excluded: &HashSet<String>,
) -> Result<Input, StoreError> {
    let baseline = code_state::baseline(conn, project.id).await?;
    let commits = code_state::baseline_commits(conn, project.id).await?;
    let mut governed = code_state::code_refs(conn, project.id, project.hash_algo_version).await?;
    governed.retain(|(blueprint, _)| !excluded.contains(blueprint));
    Ok(Input {
        docs,
        governed,
        baseline,
        commits,
        grandfathered: project.grandfathered.clone(),
        ..Input::default()
    })
}

fn impacts_hash(paths: &[String]) -> String {
    let mut sorted = paths.to_vec();
    sorted.sort();
    sha256_hex(&stringify(&Value::from(sorted)))
}

/// Files touched under the work orders of a blueprint that no pattern of any blueprint covers.
async fn suggested_additions(
    conn: &mut PgConnection,
    project: &Project,
    docs: &[ParsedDoc],
    blueprint: &ParsedDoc,
) -> Result<Vec<String>, StoreError> {
    let work_orders: Vec<String> = docs
        .iter()
        .filter(|d| d.node.label == "WorkOrder" && d.points_to("IMPLEMENTS", blueprint.id()))
        .map(|d| d.node.id.clone())
        .collect();
    if work_orders.is_empty() {
        return Ok(Vec::new());
    }
    let mut files = code_state::files_referencing(conn, project.id, &work_orders).await?;
    files.sort();
    files.dedup();
    let patterns = || blueprint.impacts_paths.iter().map(String::as_str);
    files.retain(|file| {
        !is_governed_path(file, patterns())
            && !docs.iter().any(|d| {
                d.node.label == "Blueprint"
                    && d.id() != blueprint.id()
                    && d.impacts_paths.contains(file)
            })
    });
    Ok(files)
}

/// The blueprints whose `impacts_paths` changed since the report that covered them, with the warning
/// of each.
async fn awaiting_report(
    conn: &mut PgConnection,
    project: &Project,
    docs: &[ParsedDoc],
    reported: &Map<String, Value>,
) -> Result<(Vec<Issue>, HashSet<String>), StoreError> {
    let mut warnings = Vec::new();
    let mut stale = HashSet::new();
    for doc in docs.iter().filter(|d| d.node.label == "Blueprint") {
        let current = impacts_hash(&doc.impacts_paths);
        if reported.get(doc.id()).and_then(Value::as_str) == Some(current.as_str()) {
            continue;
        }
        let id = doc.id();
        stale.insert(id.to_owned());
        let additions = suggested_additions(conn, project, docs, doc).await?;
        let message = format!("{id}'s impacts_paths changed since the last CI-verified code report (or none exists yet); its code governance baseline is left untouched until a new report arrives");
        let mut warning = Issue::new(IssueKind::AwaitingCiReport, Severity::Warning, id, message);
        warning.suggested_impacts_paths_additions = (!additions.is_empty()).then_some(additions);
        warnings.push(warning);
    }
    Ok((warnings, stale))
}

/// `buildRefreshReport`: each governed ref with the hash it was judged by.
pub(super) fn with_hashes(governed: Vec<Governed>, input: &Input) -> Vec<GovernedRef> {
    governed
        .into_iter()
        .map(|governed| {
            let hash = input
                .governed
                .iter()
                .filter(|(blueprint, _)| *blueprint == governed.blueprint_id)
                .flat_map(|(_, refs)| refs)
                .find(|code| code.key == governed.key)
                .and_then(|code| code.hash.clone());
            GovernedRef { governed, hash }
        })
        .collect()
}

struct Judged {
    docs: Vec<ParsedDoc>,
    report: RefreshReport,
    baseline: drift::Baseline,
}

/// The report of the project as it is, and the baseline accepting it would leave. Writes nothing.
async fn judge(conn: &mut PgConnection, project: &Project) -> Result<Judged, StoreError> {
    let scan = scan(conn, project).await?;
    let reported = code_state::impacts_hashes(conn, project.id).await?;
    let (warnings, stale) = awaiting_report(conn, project, &scan.docs, &reported).await?;
    let documents = scan.docs.len();
    let input = drift_input(conn, project, scan.docs, &stale).await?;
    let drift = drift::detect(&input);

    let governed = with_hashes(drift.governed, &input);
    // What a stale blueprint had recorded stays until a report covers it again.
    let mut baseline = drift.baseline;
    for id in &stale {
        if let Some(previous) = input.baseline.governs.get(id) {
            baseline.governs.insert(id.clone(), previous.clone());
        }
    }
    let mut issues = drift.issues;
    issues.extend(warnings);
    let mut report = RefreshReport {
        documents,
        errors: scan.errors,
        issues,
        governed,
        work_order_updates: drift.work_order_updates,
        baseline_written: false,
        has_blocking_issues: false,
    };
    report.has_blocking_issues = blocking(&report);
    Ok(Judged {
        docs: input.docs,
        report,
        baseline,
    })
}

fn blocking(report: &RefreshReport) -> bool {
    !report.errors.is_empty() || report.issues.iter().any(|i| i.severity == Severity::Error)
}

/// The report without writing anything; needs no lock.
///
/// # Errors
/// If the database fails.
pub async fn inspect(
    conn: &mut PgConnection,
    project: &Project,
) -> Result<RefreshReport, StoreError> {
    Ok(judge(conn, project).await?.report)
}

/// [`inspect`], and the documents it parsed: parsing them again with [`scan`] costs as much.
///
/// # Errors
/// If the database fails.
pub async fn inspect_with_docs(
    conn: &mut PgConnection,
    project: &Project,
) -> Result<(RefreshReport, Vec<ParsedDoc>), StoreError> {
    let judged = judge(conn, project).await?;
    Ok((judged.report, judged.docs))
}

/// The report, applied: work order statuses, the baseline and `last_report`.
///
/// # Errors
/// If the database fails.
pub async fn refresh(tx: &mut EngineTx) -> Result<RefreshReport, StoreError> {
    let project = tx.project().clone();
    let Judged {
        mut report,
        baseline,
        ..
    } = judge(tx.conn(), &project).await?;
    let updates = std::mem::take(&mut report.work_order_updates);
    for update in updates {
        let fields = Map::from_iter([("status".to_owned(), Value::from(update.to.as_str()))]);
        match tx.update_document(&update.id, &fields).await {
            Ok(_) => report.work_order_updates.push(update),
            Err(error) => {
                let message = format!("could not set {} to {}: {error}", update.id, update.to);
                report.issues.push(Issue::new(
                    IssueKind::StatusWriteFailed,
                    Severity::Error,
                    &update.id,
                    message,
                ));
            }
        }
    }
    // A document that fails to parse for a while must not be pruned from the baseline.
    report.baseline_written = report.errors.is_empty();
    if report.baseline_written {
        code_state::save_baseline(tx.conn(), project.id, &baseline).await?;
    }
    report.has_blocking_issues = blocking(&report);
    code_state::write_last_report(tx.conn(), project.id, &report).await?;
    Ok(report)
}

/// Accepts the current state of one document, or of `"all"`, and refreshes.
///
/// # Errors
/// With Node's message when a document is invalid or the target cannot be acknowledged.
pub async fn acknowledge(tx: &mut EngineTx, target: &str) -> Result<RefreshReport, StoreError> {
    let project = tx.project().clone();
    let scan = scan(tx.conn(), &project).await?;
    if !scan.errors.is_empty() {
        let count = scan.errors.len();
        return Err(StoreError::Refused(format!(
            "fix {count} invalid document(s) before acknowledging"
        )));
    }
    let input = drift_input(tx.conn(), &project, scan.docs, &HashSet::new()).await?;
    let accepted = drift::acknowledge(&input, target).map_err(StoreError::Refused)?;
    for update in accepted.work_order_hash_updates {
        let hashes: Map<String, Value> = update
            .blueprint_hashes
            .into_iter()
            .map(|(id, hash)| (id, Value::from(hash)))
            .collect();
        let fields = Map::from_iter([("blueprint_hashes".to_owned(), Value::Object(hashes))]);
        tx.update_document(&update.id, &fields).await?;
    }
    code_state::save_baseline(tx.conn(), project.id, &accepted.baseline).await?;
    refresh(tx).await
}
