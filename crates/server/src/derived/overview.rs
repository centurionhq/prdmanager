//! The card of each project of an organization (`api/project-overview.ts` and
//! `engine/project-overview-cache.ts`).

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex, PoisonError},
};

use axum::{extract::State, routing::get, Json, Router};
use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::{json, Value};

use crate::{
    auth::OrgAccess,
    error::ApiError,
    orgs::{visible_projects, ProjectSummary},
    rules::{drift::Severity, lifecycle_station::Station},
    state::AppState,
    store::code_state::iso,
};

pub(super) fn router() -> Router<AppState> {
    Router::new().route(
        "/api/app/organizations/{org_slug}/projects/overview",
        get(overview),
    )
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Computed {
    doc_count: usize,
    furthest_station: Station,
    andon_station: Option<Station>,
    andon_feature: Option<Value>,
    drift_errors: usize,
    drift_warnings: usize,
    awaiting_first_report: bool,
    work_orders_in_progress: usize,
    last_activity_at: Option<String>,
    last_report_at: Option<String>,
}

/// The last card of each project, good while its graph version and its newest report stay.
type Cache = HashMap<String, (i64, Option<String>, Computed)>;
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);

async fn computed(state: &AppState, org_id: &str, id: &str) -> Result<Computed, ApiError> {
    let mut tx = state.tenant(org_id).await?;
    let version: i64 = sqlx::query_scalar("SELECT graph_version FROM projects WHERE id = $1::uuid")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let report: Option<(String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT r.id::text, r.created_at FROM code_reports r JOIN api_tokens t ON t.id = r.token_id \
         WHERE r.project_id = $1::uuid ORDER BY r.created_at DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let report_id = report.as_ref().map(|(id, _)| id.clone());
    let cached = CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(id)
        .filter(|(v, r, _)| *v == version && *r == report_id)
        .map(|(_, _, computed)| computed.clone());
    if let Some(computed) = cached {
        return Ok(computed);
    }
    let activity: Option<DateTime<Utc>> = sqlx::query_scalar(
        "SELECT created_at FROM audit_log WHERE project_id = $1::uuid ORDER BY created_at DESC LIMIT 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    drop(tx);

    let project = super::project(state, org_id, id).await?;
    let _permit = super::permit().await?;
    let report_of = super::inspect(state, &project).await?;
    let scan = super::scan(state, &project).await?;
    let board = super::board::board_of(&scan.docs, &report_of);
    let andon_feature = board.andon.as_ref().and_then(|andon| {
        let doc = scan.docs.iter().find(|d| d.id() == andon.feature_id)?;
        Some(json!({ "id": andon.feature_id, "title": doc.node.title }))
    });
    let of = |severity| {
        report_of
            .issues
            .iter()
            .filter(|issue| issue.severity == severity)
            .count()
    };
    let computed = Computed {
        doc_count: scan.docs.len(),
        furthest_station: board
            .features
            .iter()
            .map(|line| line.station)
            .max()
            .unwrap_or(Station::Entrada),
        andon_station: board.andon.as_ref().map(|andon| andon.station),
        andon_feature,
        drift_errors: of(Severity::Error),
        drift_warnings: of(Severity::Warning),
        awaiting_first_report: report.is_none(),
        work_orders_in_progress: scan
            .docs
            .iter()
            .filter(|d| d.text("type") == Some("WO") && d.text("status") == Some("in_progress"))
            .count(),
        last_activity_at: activity.map(iso),
        last_report_at: report.map(|(_, at)| iso(at)),
    };
    CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(id.to_owned(), (version, report_id, computed.clone()));
    Ok(computed)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    #[serde(flatten)]
    project: ProjectSummary,
    my_role: String,
    #[serde(flatten)]
    computed: Computed,
    member_count: i64,
}

/// One project after another: a card may parse every document of its project.
async fn overview(State(state): State<AppState>, org: OrgAccess) -> Result<Json<Value>, ApiError> {
    let projects = visible_projects(&state, &org).await?;
    let mut tx = state.tenant(&org.org_id).await?;
    let members: Vec<(String, i64, Option<String>)> = sqlx::query_as(
        "SELECT project_id::text, count(*), max(role::text) FILTER (WHERE user_id = $1) \
         FROM project_members GROUP BY project_id",
    )
    .bind(&org.session.user_id)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    let mut cards = Vec::with_capacity(projects.len());
    for project in projects {
        let member = members.iter().find(|(id, ..)| *id == project.id);
        let role = if org.role.is_admin() {
            Some("admin".to_owned())
        } else {
            member.and_then(|(_, _, role)| role.clone())
        };
        let Some(my_role) = role else {
            continue;
        };
        let member_count = member.map_or(0, |(_, count, _)| *count);
        cards.push(Card {
            computed: computed(&state, &org.org_id, &project.id).await?,
            project,
            my_role,
            member_count,
        });
    }
    Ok(Json(json!({ "projects": cards })))
}
