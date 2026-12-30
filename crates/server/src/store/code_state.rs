//! What the engine reads and writes beside the documents: the baseline, the reported commits and code
//! refs, the last refresh report and the flags of the graph projection.

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::{Map, Value};
use sqlx::{types::Json, PgConnection};
use uuid::Uuid;

use crate::rules::drift::{Baseline, CodeRef, Commit};

/// `Date.prototype.toISOString`.
#[must_use]
pub fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// # Errors
/// If the database fails.
pub async fn baseline(conn: &mut PgConnection, project: Uuid) -> Result<Baseline, sqlx::Error> {
    let stored: Option<Json<Baseline>> =
        sqlx::query_scalar("SELECT baseline FROM project_baselines WHERE project_id = $1")
            .bind(project)
            .fetch_optional(conn)
            .await?;
    Ok(stored.map_or_else(
        || Baseline {
            version: 1,
            ..Baseline::default()
        },
        |Json(baseline)| baseline,
    ))
}

/// # Errors
/// If the database fails.
pub async fn save_baseline(
    conn: &mut PgConnection,
    project: Uuid,
    baseline: &Baseline,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO project_baselines (project_id, org_id, baseline, updated_at) \
         VALUES ($1, NULLIF(current_setting('app.org_id', true), ''), $2, clock_timestamp()) \
         ON CONFLICT (project_id) DO UPDATE SET baseline = $2, updated_at = clock_timestamp()",
    )
    .bind(project)
    .bind(Json(baseline))
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct CommitRow {
    sha: String,
    parents: Vec<String>,
    author: String,
    date: DateTime<Utc>,
    subject: String,
    refs: Vec<String>,
    files: Vec<String>,
    trust: String,
}

impl CommitRow {
    fn commit(self, trust: bool) -> Commit {
        Commit {
            sha: self.sha,
            parents: self.parents,
            author: self.author,
            date: iso(self.date),
            subject: self.subject,
            refs: self.refs,
            files: self.files,
            trust: trust.then_some(self.trust),
        }
    }
}

const COMMITS: &str = "SELECT sha, parents, author, date, subject, refs, files, \
    trust::text AS trust FROM commits WHERE project_id = $1";

/// The commits drift reads, the newest first.
///
/// # Errors
/// If the database fails.
pub async fn baseline_commits(
    conn: &mut PgConnection,
    project: Uuid,
) -> Result<Vec<Commit>, sqlx::Error> {
    let rows: Vec<CommitRow> = sqlx::query_as(&format!("{COMMITS} AND trust = 'baseline'"))
        .bind(project)
        .fetch_all(conn)
        .await?;
    let mut commits: Vec<_> = rows.into_iter().map(|row| row.commit(false)).collect();
    commits.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(commits)
}

/// A commit CI reported, with its `trust`. An `import` placeholder answers as an unknown sha.
///
/// # Errors
/// If the database fails.
pub async fn reported_commit(
    conn: &mut PgConnection,
    project: Uuid,
    sha: &str,
) -> Result<Option<Commit>, sqlx::Error> {
    let hex = |b: u8| b.is_ascii_digit() || (b'a'..=b'f').contains(&b);
    if !(7..=40).contains(&sha.len()) || !sha.bytes().all(hex) {
        return Ok(None);
    }
    let row: Option<CommitRow> = sqlx::query_as(&format!(
        "{COMMITS} AND sha = $2 AND trust IN ('baseline', 'preview')"
    ))
    .bind(project)
    .bind(sha)
    .fetch_optional(conn)
    .await?;
    Ok(row.map(|row| row.commit(true)))
}

/// The files of the commits of any trust whose `Refs:` name one of these work orders.
///
/// # Errors
/// If the database fails.
pub async fn files_referencing(
    conn: &mut PgConnection,
    project: Uuid,
    work_orders: &[String],
) -> Result<Vec<String>, sqlx::Error> {
    let files: Vec<Vec<String>> =
        sqlx::query_scalar("SELECT files FROM commits WHERE project_id = $1 AND refs && $2")
            .bind(project)
            .bind(work_orders)
            .fetch_all(conn)
            .await?;
    Ok(files.concat())
}

/// The code refs of the last baseline report, per blueprint in the order they come.
///
/// # Errors
/// If the database fails.
pub async fn code_refs(
    conn: &mut PgConnection,
    project: Uuid,
    hash_algo_version: i32,
) -> Result<Vec<(String, Vec<CodeRef>)>, sqlx::Error> {
    type Row = (String, String, String, Option<String>, Option<String>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT blueprint_id, ref_key, path, symbol, hash FROM project_code_refs \
         WHERE project_id = $1 AND hash_algo_version = $2",
    )
    .bind(project)
    .bind(hash_algo_version)
    .fetch_all(conn)
    .await?;
    let mut governed: Vec<(String, Vec<CodeRef>)> = Vec::new();
    for (blueprint, key, path, symbol, hash) in rows {
        let code = CodeRef {
            key,
            path,
            symbol,
            hash,
        };
        match governed.iter_mut().find(|(id, _)| *id == blueprint) {
            Some((_, refs)) => refs.push(code),
            None => governed.push((blueprint, vec![code])),
        }
    }
    Ok(governed)
}

/// The hash of the `impacts_paths` of each blueprint as of the report that covered it.
///
/// # Errors
/// If the database fails.
pub async fn impacts_hashes(
    conn: &mut PgConnection,
    project: Uuid,
) -> Result<Map<String, Value>, sqlx::Error> {
    let stored: Option<Option<Json<Map<String, Value>>>> =
        sqlx::query_scalar("SELECT impacts_hashes FROM project_code_state WHERE project_id = $1")
            .bind(project)
            .fetch_optional(conn)
            .await?;
    Ok(stored.flatten().map_or_else(Map::new, |Json(map)| map))
}

/// # Errors
/// If the database fails.
pub async fn write_last_report(
    conn: &mut PgConnection,
    project: Uuid,
    report: &impl Serialize,
) -> Result<(), sqlx::Error> {
    let report = serde_json::to_value(report).map_err(|error| sqlx::Error::Encode(error.into()))?;
    sqlx::query(
        "INSERT INTO project_code_state (project_id, org_id, last_report) \
         VALUES ($1, NULLIF(current_setting('app.org_id', true), ''), $2) \
         ON CONFLICT (project_id) DO UPDATE SET last_report = $2",
    )
    .bind(project)
    .bind(Json(report))
    .execute(conn)
    .await?;
    Ok(())
}

/// Branch, sha and date of the last baseline report.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BaselineWindow {
    pub branch: Option<String>,
    pub sha: String,
    pub reported_at: Option<String>,
}

/// # Errors
/// If the database fails.
pub async fn baseline_window(
    conn: &mut PgConnection,
    project: Uuid,
) -> Result<Option<BaselineWindow>, sqlx::Error> {
    type Row = (Option<String>, Option<String>, Option<DateTime<Utc>>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT latest_baseline_head_sha, latest_baseline_branch, latest_baseline_reported_at \
         FROM project_code_state WHERE project_id = $1",
    )
    .bind(project)
    .fetch_optional(conn)
    .await?;
    Ok(row.and_then(|(sha, branch, reported_at)| {
        Some(BaselineWindow {
            branch,
            sha: sha.filter(|sha| !sha.is_empty())?,
            reported_at: reported_at.map(iso),
        })
    }))
}

/// Notes that the graph is behind: the writes do it in their own transaction.
///
/// # Errors
/// If the database fails.
pub async fn mark_graph_dirty(conn: &mut PgConnection, project: Uuid) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE projects SET graph_version = graph_version + 1, graph_dirty = true WHERE id = $1",
    )
    .bind(project)
    .execute(conn)
    .await?;
    Ok(())
}
