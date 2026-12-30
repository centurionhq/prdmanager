//! Reads of history: the audit log, commits and code reports, as `packages/server/src/api/audit-log.ts`,
//! `project-code-history.ts` and `drift.ts` answer them (SDD-176 phase 2).

use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use axum::{extract::State, routing::get, Json, Router};
use chrono::{DateTime, Days, Local, NaiveDate, TimeZone, Utc};
use regex::{Captures, Regex};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::{OrgAccess, ProjectAccess},
    documents::iso,
    error::ApiError,
    pagination::{invalid_cursor, paginate, Cursor, PageRequest},
    permissions::Action,
    query::{invalid, Query},
    state::AppState,
};

const ORGANIZATION: &str = "/api/app/organizations/{org_slug}";
const PROJECT: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}";
const DEFAULT_AUDIT_LIMIT: i64 = 50;
const DEFAULT_COMMITS_LIMIT: i64 = 50;

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route(&format!("{PROJECT}/audit-log"), get(project_audit_log))
        .route(&format!("{ORGANIZATION}/audit-log"), get(org_audit_log))
        .route(&format!("{PROJECT}/audit-log/facets"), get(project_facets))
        .route(&format!("{ORGANIZATION}/audit-log/facets"), get(org_facets))
        .route(&format!("{PROJECT}/commits"), get(commits))
        .route(&format!("{PROJECT}/drift/reports"), get(drift_reports))
}

/// An ISO-8601 instant as `auditLogQuerySchema` takes it and as `new Date` reads it: a day past the
/// end of its month runs into the next one, and a time without offset is local.
fn instant(text: &str, day_edge: (u32, u32, u32, u32)) -> Option<DateTime<Utc>> {
    static ISO: LazyLock<Option<Regex>> = LazyLock::new(|| {
        Regex::new(
            r"^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.([0-9]+))?)?(Z|([+-])([0-9]{2}):([0-9]{2}))?)?$",
        )
        .ok()
    });
    let found = ISO.as_ref()?.captures(text)?;
    let number = |found: &Captures, group| {
        found
            .get(group)
            .map_or(Some(0), |digits| digits.as_str().parse::<u32>().ok())
    };
    let (month, day) = (number(&found, 2)?, number(&found, 3)?);
    if !(1..=31).contains(&day) {
        return None;
    }
    let date = NaiveDate::from_ymd_opt(found[1].parse().ok()?, month, 1)?
        .checked_add_days(Days::new(u64::from(day - 1)))?;
    let date_only = found.get(4).is_none();
    let (hour, minute, second, milli) = if date_only {
        day_edge
    } else {
        let fraction = found.get(7).map_or("", |digits| digits.as_str());
        let milli = format!("{fraction:0<3}")[..3].parse().ok()?;
        (
            number(&found, 4)?,
            number(&found, 5)?,
            number(&found, 6)?,
            milli,
        )
    };
    // 24:00 is the midnight that ends the day.
    let end_of_day = hour == 24 && minute == 0 && second == 0 && milli == 0;
    let (date, hour) = if end_of_day {
        (date.succ_opt()?, 0)
    } else {
        (date, hour)
    };
    let time = date.and_hms_milli_opt(hour, minute, second, milli)?;
    match found.get(8) {
        Some(offset) if offset.as_str() != "Z" => {
            let (hours, minutes) = (number(&found, 10)?, number(&found, 11)?);
            if hours > 23 || minutes > 59 {
                return None;
            }
            let ahead = chrono::Duration::minutes(i64::from(hours * 60 + minutes));
            let utc = time.and_utc();
            Some(if &found[9] == "+" {
                utc - ahead
            } else {
                utc + ahead
            })
        }
        None if !date_only => Local
            .from_local_datetime(&time)
            .earliest()
            .map(|local| local.to_utc()),
        _ => Some(time.and_utc()),
    }
}

/// The filters and the page of `GET .../audit-log`.
struct AuditQuery<'a> {
    action: Option<&'a str>,
    from: Option<DateTime<Utc>>,
    to: Option<DateTime<Utc>>,
    actor_type: Option<&'a str>,
    actor_id: Option<&'a str>,
    page: PageRequest,
}

impl<'a> AuditQuery<'a> {
    fn read(query: &'a Query) -> Result<Self, ApiError> {
        // A date alone is the whole day: `from` its first millisecond, `to` its last.
        let bound = |name: &'a str, edge| {
            query
                .text(name)?
                .map(|text| instant(text, edge).ok_or_else(invalid))
                .transpose()
        };
        let action = query.string("action", 1, 120)?;
        let from = bound("from", (0, 0, 0, 0))?;
        let to = bound("to", (23, 59, 59, 999))?;
        let actor_type = query.string("actorType", 1, 40)?;
        let actor_id = query.string("actorId", 1, 200)?;
        // Last: Node refuses the query before the cursor.
        let page = PageRequest::read(query)?;
        Ok(Self {
            action,
            from,
            to,
            actor_type,
            actor_id,
            page,
        })
    }
}

/// An audit row, without the `ip` and `user_agent` no client gets.
#[derive(sqlx::FromRow)]
struct AuditRow {
    id: String,
    actor_type: String,
    actor_id: String,
    action: String,
    target: String,
    metadata: Value,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct Actor<'a> {
    r#type: &'a str,
    id: &'a str,
    name: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuditEntry<'a> {
    id: &'a str,
    actor: Actor<'a>,
    action: &'a str,
    target: &'a str,
    metadata: &'a Value,
    #[serde(serialize_with = "iso")]
    created_at: DateTime<Utc>,
}

/// Display names by `(actor type, actor id)`. An actor without one is absent.
type Names = HashMap<(String, String), String>;

async fn actor_names(
    state: &AppState,
    org_id: &str,
    actors: &[(&str, &str)],
) -> Result<Names, ApiError> {
    let ids = |wanted: &str| {
        let mut ids: Vec<&str> = actors
            .iter()
            .filter(|(kind, _)| *kind == wanted)
            .map(|(_, id)| *id)
            .collect();
        ids.sort_unstable();
        ids.dedup();
        ids
    };
    let mut names = Names::new();
    for id in ids("agent") {
        let name = id.strip_prefix("agent:").unwrap_or(id);
        if !name.is_empty() {
            names.insert(("agent".into(), id.into()), name.into());
        }
    }
    let users = ids("user");
    if !users.is_empty() {
        let rows: Vec<(String, String)> =
            sqlx::query_as(r#"SELECT "id", "name" FROM "user" WHERE "id" = ANY($1)"#)
                .bind(users)
                .fetch_all(state.pool())
                .await?;
        names.extend(
            rows.into_iter()
                .map(|(id, name)| (("user".into(), id), name)),
        );
    }
    let tokens = ids("token");
    if !tokens.is_empty() {
        let mut tx = state.tenant(org_id).await?;
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT id::text, name FROM api_tokens WHERE id::text = ANY($1) AND org_id = $2",
        )
        .bind(tokens)
        .bind(org_id)
        .fetch_all(&mut *tx)
        .await?;
        names.extend(
            rows.into_iter()
                .map(|(id, name)| (("token".into(), id), name)),
        );
    }
    Ok(names)
}

/// The rows of the scope of `$1` (organization) and `$2` (project, or all of them) that pass the
/// filters `$3` to `$7`.
const AUDIT_FILTER: &str = "FROM audit_log WHERE org_id = $1 \
     AND ($2::text IS NULL OR project_id = $2::text::uuid) \
     AND ($3::text IS NULL OR action = $3) \
     AND ($4::timestamptz IS NULL OR created_at >= $4) \
     AND ($5::timestamptz IS NULL OR created_at <= $5) \
     AND ($6::text IS NULL OR actor_type = $6) \
     AND ($7::text IS NULL OR actor_id = $7)";

/// The page and the total it was cut from.
async fn audit_rows(
    state: &AppState,
    org_id: &str,
    project_id: Option<&str>,
    filters: &AuditQuery<'_>,
    limit: i64,
) -> Result<(Vec<AuditRow>, i64), ApiError> {
    let mut tx = state.tenant(org_id).await?;
    let cursor = filters.page.cursor.as_ref();
    let sql = format!(
        "SELECT id::text AS id, actor_type, actor_id, action, target, metadata, created_at \
         {AUDIT_FILTER} AND ($8::timestamptz IS NULL OR created_at < $8 \
                             OR (created_at = $8 AND audit_log.id < $9::text::uuid)) \
         ORDER BY created_at DESC, audit_log.id DESC LIMIT $10"
    );
    let rows = sqlx::query_as(&sql)
        .bind(org_id)
        .bind(project_id)
        .bind(filters.action)
        .bind(filters.from)
        .bind(filters.to)
        .bind(filters.actor_type)
        .bind(filters.actor_id)
        .bind(cursor.map(|cursor| cursor.timestamp))
        .bind(cursor.map(|cursor| cursor.id.as_str()))
        .bind(limit + 1)
        .fetch_all(&mut *tx)
        .await?;
    let total = sqlx::query_scalar(&format!("SELECT count(*) {AUDIT_FILTER}"))
        .bind(org_id)
        .bind(project_id)
        .bind(filters.action)
        .bind(filters.from)
        .bind(filters.to)
        .bind(filters.actor_type)
        .bind(filters.actor_id)
        .fetch_one(&mut *tx)
        .await?;
    Ok((rows, total))
}

async fn audit_log(
    state: &AppState,
    org_id: &str,
    project_id: Option<&str>,
    query: &Query,
) -> Result<Json<Value>, ApiError> {
    let filters = AuditQuery::read(query)?;
    let limit = filters.page.limit.unwrap_or(DEFAULT_AUDIT_LIMIT);
    // As Node: a page that cannot be read is blamed on the cursor, such as one with a made-up id.
    let (rows, total) = audit_rows(state, org_id, project_id, &filters, limit)
        .await
        .map_err(|_| invalid_cursor())?;
    let (rows, next_cursor) = paginate(rows, usize::try_from(limit).unwrap_or(0), |row| Cursor {
        timestamp: row.created_at,
        id: row.id.clone(),
    });
    let actors: Vec<_> = rows
        .iter()
        .map(|row| (row.actor_type.as_str(), row.actor_id.as_str()))
        .collect();
    let names = actor_names(state, org_id, &actors).await?;
    let entries: Vec<_> = rows
        .iter()
        .map(|row| AuditEntry {
            id: &row.id,
            actor: Actor {
                r#type: &row.actor_type,
                id: &row.actor_id,
                name: names
                    .get(&(row.actor_type.clone(), row.actor_id.clone()))
                    .map(String::as_str),
            },
            action: &row.action,
            target: &row.target,
            metadata: &row.metadata,
            created_at: row.created_at,
        })
        .collect();
    Ok(Json(
        json!({ "entries": entries, "nextCursor": next_cursor, "total": total }),
    ))
}

async fn project_audit_log(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::ManageProjectSettings)?;
    audit_log(&state, &access.org_id, Some(&access.project_id), &query).await
}

/// It spans every project: only owners and admins of the organization.
async fn org_audit_log(
    State(state): State<AppState>,
    access: OrgAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    if !access.role.is_admin() {
        return Err(ApiError::forbidden());
    }
    audit_log(&state, &access.org_id, None, &query).await
}

/// The distinct actions and actors of the scope, the most frequent first.
async fn facets(
    state: &AppState,
    org_id: &str,
    project_id: Option<&str>,
) -> Result<Json<Value>, ApiError> {
    const SCOPE: &str =
        "FROM audit_log WHERE org_id = $1 AND ($2::text IS NULL OR project_id = $2::text::uuid)";
    let mut tx = state.tenant(org_id).await?;
    let actions: Vec<(String, i64)> = sqlx::query_as(&format!(
        "SELECT action, count(*) {SCOPE} GROUP BY action ORDER BY count(*) DESC, action"
    ))
    .bind(org_id)
    .bind(project_id)
    .fetch_all(&mut *tx)
    .await?;
    let actors: Vec<(String, String, i64)> = sqlx::query_as(&format!(
        "SELECT actor_type, actor_id, count(*) {SCOPE} GROUP BY actor_type, actor_id \
         ORDER BY count(*) DESC, actor_type, actor_id"
    ))
    .bind(org_id)
    .bind(project_id)
    .fetch_all(&mut *tx)
    .await?;
    let total: i64 = sqlx::query_scalar(&format!("SELECT count(*) {SCOPE}"))
        .bind(org_id)
        .bind(project_id)
        .fetch_one(&mut *tx)
        .await?;
    drop(tx);
    let refs: Vec<_> = actors
        .iter()
        .map(|(kind, id, _)| (kind.as_str(), id.as_str()))
        .collect();
    let names = actor_names(state, org_id, &refs).await?;
    let actions: Vec<_> = actions
        .into_iter()
        .map(|(action, count)| json!({ "action": action, "count": count }))
        .collect();
    let actors: Vec<_> = actors
        .into_iter()
        .map(|(kind, id, count)| {
            let name = names.get(&(kind.clone(), id.clone()));
            json!({ "type": kind, "id": id, "name": name, "count": count })
        })
        .collect();
    Ok(Json(
        json!({ "actions": actions, "actors": actors, "total": total }),
    ))
}

async fn project_facets(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::ManageProjectSettings)?;
    facets(&state, &access.org_id, Some(&access.project_id)).await
}

async fn org_facets(
    State(state): State<AppState>,
    access: OrgAccess,
) -> Result<Json<Value>, ApiError> {
    if !access.role.is_admin() {
        return Err(ApiError::forbidden());
    }
    facets(&state, &access.org_id, None).await
}

#[derive(Serialize, sqlx::FromRow)]
struct Commit {
    sha: String,
    subject: String,
    author: String,
    #[serde(serialize_with = "iso")]
    date: DateTime<Utc>,
    refs: Vec<String>,
    files: Vec<String>,
    trust: String,
}

async fn commit_rows(
    state: &AppState,
    access: &ProjectAccess,
    branch: Option<&str>,
    cursor: Option<&Cursor>,
    limit: i64,
) -> Result<Vec<Commit>, ApiError> {
    let mut tx = state.tenant(&access.org_id).await?;
    Ok(sqlx::query_as(
        "SELECT sha, subject, author, date, refs, files, trust::text AS trust FROM commits \
         WHERE project_id = $1::uuid AND org_id = $2 \
           AND ($3::text IS NULL OR branches @> ARRAY[$3]::text[]) \
           AND ($4::timestamptz IS NULL OR date < $4 OR (date = $4 AND sha < $5)) \
         ORDER BY date DESC, sha DESC LIMIT $6",
    )
    .bind(&access.project_id)
    .bind(&access.org_id)
    .bind(branch)
    .bind(cursor.map(|cursor| cursor.timestamp))
    .bind(cursor.map(|cursor| cursor.id.as_str()))
    .bind(limit + 1)
    .fetch_all(&mut *tx)
    .await?)
}

async fn commits(
    State(state): State<AppState>,
    access: ProjectAccess,
    query: Query,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let branch = query.string("ref", 1, usize::MAX)?;
    let page = PageRequest::read(&query)?;
    let limit = page.limit.unwrap_or(DEFAULT_COMMITS_LIMIT);
    let rows = commit_rows(&state, &access, branch, page.cursor.as_ref(), limit)
        .await
        .map_err(|_| invalid_cursor())?;
    let (commits, next_cursor) =
        paginate(rows, usize::try_from(limit).unwrap_or(0), |row| Cursor {
            timestamp: row.date,
            id: row.sha.clone(),
        });
    Ok(Json(
        json!({ "commits": commits, "nextCursor": next_cursor }),
    ))
}

/// What the dashboard reads of the stored result of a report: `codeReportResponseSchema`. A result
/// that does not fit counts no issues.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
pub(crate) struct ReportResult {
    mode: ReportMode,
    report_id: String,
    head_sha: String,
    pub(crate) issues: Vec<ReportIssue>,
    pub(crate) has_blocking_issues: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum ReportMode {
    Baseline,
    Preview,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)]
pub(crate) struct ReportIssue {
    pub(crate) kind: String,
    pub(crate) severity: Severity,
    pub(crate) node_id: String,
    /// Optional, never `null`.
    #[serde(default, deserialize_with = "present")]
    pub(crate) target: Option<String>,
    pub(crate) message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Severity {
    Error,
    Warning,
}

fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

/// The stored result of a report, or `None` if it does not fit.
pub(crate) fn report_result(result: Value) -> Option<ReportResult> {
    let is_sha = |sha: &str| {
        (7..=40).contains(&sha.len()) && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    };
    serde_json::from_value::<ReportResult>(result)
        .ok()
        .filter(|result| is_sha(&result.head_sha))
}

/// Issue count and whether any blocks.
fn verdict(result: Value) -> (usize, bool) {
    report_result(result).map_or((0, false), |result| {
        (result.issues.len(), result.has_blocking_issues)
    })
}

#[derive(sqlx::FromRow)]
struct ReportRow {
    id: String,
    mode: String,
    head_sha: String,
    branch: Option<String>,
    token_name: String,
    result: Value,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReportSummary {
    id: String,
    mode: String,
    head_sha: String,
    branch: Option<String>,
    token_name: String,
    issue_count: usize,
    has_blocking_issues: bool,
    #[serde(serialize_with = "iso")]
    created_at: DateTime<Utc>,
}

/// `buildDashboard` of Node: the official report is the newest baseline, and each branch has its
/// newest preview. `history` comes newest first.
fn dashboard(history: &[ReportSummary]) -> Value {
    let official = history.iter().find(|report| report.mode == "baseline");
    let mut branches = HashSet::new();
    let previews: Vec<_> = history
        .iter()
        .filter(|report| report.mode != "baseline")
        .filter(|report| branches.insert(report.branch.as_deref().unwrap_or_default()))
        .collect();
    json!({ "official": official, "previews": previews, "history": history })
}

/// The stored reports only. The detail of one report and the live drift scan the documents: they are
/// in [`crate::derived`].
async fn drift_reports(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let rows: Vec<ReportRow> = sqlx::query_as(
        "SELECT r.id::text AS id, r.mode::text AS mode, r.head_sha, r.branch, t.name AS token_name, \
                r.result, r.created_at \
         FROM code_reports r JOIN api_tokens t ON t.id = r.token_id \
         WHERE r.project_id = $1::uuid AND r.org_id = $2 \
         ORDER BY r.created_at DESC LIMIT 200",
    )
    .bind(&access.project_id)
    .bind(&access.org_id)
    .fetch_all(&mut *tx)
    .await?;
    let history: Vec<_> = rows
        .into_iter()
        .map(|row| {
            let (issue_count, has_blocking_issues) = verdict(row.result);
            ReportSummary {
                id: row.id,
                mode: row.mode,
                head_sha: row.head_sha,
                branch: row.branch,
                token_name: row.token_name,
                issue_count,
                has_blocking_issues,
                created_at: row.created_at,
            }
        })
        .collect();
    Ok(Json(dashboard(&history)))
}
