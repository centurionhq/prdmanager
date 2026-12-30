//! Reads of designs and design systems (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].

use std::{collections::HashMap, sync::LazyLock};

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, SecondsFormat, Utc};
use regex::Regex;
use serde::{Serialize, Serializer};
use serde_json::{json, Value};
use sqlx::{Postgres, Transaction};

use crate::{
    auth::ProjectAccess,
    error::ApiError,
    permissions::{can, Action},
    state::AppState,
};

const PROJECT: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}";

pub(crate) fn router() -> Router<AppState> {
    let design = format!("{PROJECT}/designs/{{design_id}}");
    Router::new()
        .route(&format!("{design}/locks"), get(locks))
        .route(&format!("{design}/share"), get(share))
        .route(&format!("{PROJECT}/construir-metrics"), get(edit_metrics))
}

/// `z.uuid()`: what is not one is not found.
pub(crate) fn is_uuid(value: &str) -> bool {
    static UUID: LazyLock<Option<Regex>> = LazyLock::new(|| {
        Regex::new(
            "^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}\
             |00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$",
        )
        .ok()
    });
    UUID.as_ref().is_some_and(|uuid| uuid.is_match(value))
}

/// `Date.toISOString`.
pub(crate) fn iso(time: DateTime<Utc>) -> String {
    time.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// [`iso`] for a field of a DTO.
pub(crate) fn serialize_iso<S: Serializer>(
    time: &DateTime<Utc>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&iso(*time))
}

type Params = Path<HashMap<String, String>>;

/// The id of the design of the path, only if it is of this project and the caller sees it, with the
/// transaction it was found in.
async fn find_design<'a>(
    state: &AppState,
    access: &ProjectAccess,
    params: &'a HashMap<String, String>,
) -> Result<(Transaction<'static, Postgres>, &'a str), ApiError> {
    access.require(Action::View)?;
    let id = params
        .get("design_id")
        .filter(|id| is_uuid(id))
        .ok_or_else(ApiError::not_found)?;
    let mut tx = state.tenant(&access.org_id).await?;
    sqlx::query(
        "SELECT 1 FROM design_projects WHERE id = $1::uuid AND org_id = $2 AND project_id = $3::uuid",
    )
    .bind(id)
    .bind(&access.org_id)
    .bind(&access.project_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    Ok((tx, id))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Lock {
    path: String,
    element_id: String,
    locked_by: String,
    locked_by_name: String,
    #[serde(serialize_with = "serialize_iso")]
    locked_at: DateTime<Utc>,
}

async fn locks(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    let (mut tx, id) = find_design(&state, &access, &params).await?;
    let locks: Vec<Lock> = sqlx::query_as(
        r#"SELECT l.path, l.element_id, l.locked_by, u.name AS locked_by_name, l.locked_at
           FROM design_element_locks l JOIN "user" u ON u.id = l.locked_by
           WHERE l.design_id = $1::uuid AND l.org_id = $2
           ORDER BY l.locked_at, l.id"#,
    )
    .bind(id)
    .bind(&access.org_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({ "locks": locks })))
}

async fn share(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    find_design(&state, &access, &params).await?;
    Ok(Json(json!({ "share": {
        "scope": "project",
        "publicLink": false,
        "canComment": can(access.role, Action::Comment),
        "canEdit": can(access.role, Action::EditDocument),
    } })))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct EditCounts {
    design_id: String,
    title: String,
    manual_edits: i32,
    undos: i32,
    redos: i32,
}

/// How much each design was corrected by hand (`.../construir-metrics`).
async fn edit_metrics(
    State(state): State<AppState>,
    access: ProjectAccess,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let designs: Vec<EditCounts> = sqlx::query_as(
        "SELECT d.id::text AS design_id, d.title,
           count(*) FILTER (WHERE r.origin = 'manual')::int AS manual_edits,
           count(*) FILTER (WHERE r.history_step = 'undo')::int AS undos,
           count(*) FILTER (WHERE r.history_step = 'redo')::int AS redos
         FROM design_projects d
         LEFT JOIN design_revisions r ON r.design_id = d.id AND r.org_id = d.org_id
         WHERE d.org_id = $1 AND d.project_id = $2::uuid
         GROUP BY d.id ORDER BY d.created_at, d.id",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .fetch_all(&mut *tx)
    .await?;
    let total = |count: fn(&EditCounts) -> i32| designs.iter().map(count).sum::<i32>();
    let totals = json!({
        "manualEdits": total(|design| design.manual_edits),
        "undos": total(|design| design.undos),
        "redos": total(|design| design.redos),
    });
    Ok(Json(json!({ "designs": designs, "totals": totals })))
}
