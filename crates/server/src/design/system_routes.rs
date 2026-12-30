//! The design systems a project owns (`api/design-system*.ts`). The ones the server ships live in
//! `@prdm/design-content`: whatever needs their content is left to Node, and so is the list, which mixes
//! both.

use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use prdm_design_html::system::SystemDocument;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    requests,
    routes::{ok, Answer, Call, Stop},
    systems::{self, System, SystemDraft},
};
use crate::{
    designs::{is_shipped_system, iso},
    error::ApiError,
    permissions::{can, Action},
};

const DOCUMENT_KEYS: [&str; 7] = [
    "name",
    "category",
    "rules",
    "voice",
    "imageRules",
    "tokens",
    "components",
];

fn project(call: &Call) -> Result<Uuid, Stop> {
    Ok(Uuid::parse_str(&call.access.project_id).map_err(ApiError::internal)?)
}

async fn find(call: &Call, id: &str) -> Result<System, Stop> {
    let id = Uuid::parse_str(id).map_err(|_| Stop::Node)?;
    let pool = call.state.pool();
    let found = systems::find(pool, &call.access.org_id, project(call)?, id).await?;
    found.ok_or(Stop::Node)
}

async fn document(call: &Call, id: Uuid, version: i32) -> Result<Value, Stop> {
    let pool = call.state.pool();
    let found = systems::document(pool, &call.access.org_id, project(call)?, id, version).await?;
    found.ok_or(Stop::Node)
}

async fn record(call: &Call, system: &System) -> Result<Value, Stop> {
    let status = if system.approved_version == Some(system.version) {
        "approved"
    } else {
        "draft"
    };
    Ok(json!({
        "id": system.id, "name": system.name, "category": system.category, "version": system.version,
        "status": status, "origin": system.origin, "approvedVersion": system.approved_version,
        "document": document(call, system.id, system.version).await?,
        "updatedAt": iso(system.updated_at),
    }))
}

/// A document as it may be stored; anything else is Node's to refuse.
fn draft(value: Value) -> Result<SystemDraft, Stop> {
    let document: SystemDocument = serde_json::from_value(value).map_err(|_| Stop::Node)?;
    let document = document.cleaned().map_err(|_| Stop::Node)?;
    Ok(SystemDraft {
        name: document.name.clone(),
        category: document.category.clone(),
        document: serde_json::to_value(document).map_err(ApiError::internal)?,
    })
}

pub(super) async fn detail(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let id = call.param("system_id");
    if is_shipped_system(id) {
        return Err(Stop::Node);
    }
    let system = find(call, id).await?;
    let mut body = record(call, &system).await?;
    body["source"] = "project".into();
    ok(body)
}

pub(super) async fn create(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let body = requests::object(&body, &["name"], &["from"]).ok_or(Stop::Node)?;
    let name = requests::text(&body["name"], 1, 80).ok_or(Stop::Node)?;
    let mut source = json!({
        "name": name, "category": "", "rules": "", "voice": "", "imageRules": "",
        "tokens": { "color": { "light": {}, "dark": {} }, "typography": {}, "spacing": {},
                    "radius": {}, "shadow": {} },
        "components": [],
    });
    let mut origin = json!({ "kind": "manual" });
    if let Some(from) = body.get("from") {
        let from = requests::text(from, 1, 100).ok_or(Stop::Node)?;
        if is_shipped_system(from) {
            return Err(Stop::Node);
        }
        let system = find(call, from).await?;
        source = document(call, system.id, system.version).await?;
        source["name"] = name.into();
        origin["ref"] = from.into();
    }
    let draft = draft(source)?;
    let (pool, org, user) = (call.state.pool(), &call.access.org_id, &call.access.user_id);
    let made = systems::create(pool, org, project(call)?, &draft, &origin, user).await?;
    let body = record(call, &made).await?;
    Ok(Answer(StatusCode::CREATED, Some(body)))
}

/// Replaces the parts given; the rest stays as the expected version has it.
pub(super) async fn edit(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let changes = requests::object(&body, &["expectedVersion"], &DOCUMENT_KEYS)
        .filter(|changes| changes.len() > 1)
        .ok_or(Stop::Node)?;
    let expected = requests::integer(&changes["expectedVersion"], 1).ok_or(Stop::Node)?;
    let current = find(call, call.param("system_id")).await?;
    let mut merged = document(call, current.id, current.version).await?;
    for key in DOCUMENT_KEYS {
        if let Some(value) = changes.get(key) {
            merged[key] = value.clone();
        }
    }
    let draft = draft(merged)?;
    write(call, current.id, expected, &draft).await
}

async fn write(call: &Call, id: Uuid, expected: i32, draft: &SystemDraft) -> Result<Answer, Stop> {
    let (pool, org, user) = (call.state.pool(), &call.access.org_id, &call.access.user_id);
    let saved = systems::save(pool, org, project(call)?, id, expected, draft, user).await?;
    ok(record(call, &saved.ok_or(Stop::Node)?).await?)
}

/// Writes an earlier version again as the newest one; by default, the one before the head.
pub(super) async fn undo(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let body = requests::object(&body, &["expectedVersion"], &["version"]).ok_or(Stop::Node)?;
    let expected = requests::integer(&body["expectedVersion"], 1).ok_or(Stop::Node)?;
    let target = match body.get("version") {
        Some(version) => requests::integer(version, 1).ok_or(Stop::Node)?,
        None => expected - 1,
    };
    if target < 1 || target >= expected {
        return Err(Stop::Node);
    }
    let current = find(call, call.param("system_id")).await?;
    let written = document(call, current.id, target).await?;
    let text = |key: &str| written[key].as_str().unwrap_or_default().to_owned();
    let draft = SystemDraft {
        name: text("name"),
        category: text("category"),
        document: written.clone(),
    };
    write(call, current.id, expected, &draft).await
}

type Version = (
    i32,
    String,
    DateTime<Utc>,
    Option<String>,
    Option<DateTime<Utc>>,
);

pub(super) async fn versions(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let system = find(call, call.param("system_id")).await?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let versions: Vec<Version> = sqlx::query_as(
        "SELECT version, created_by, created_at, approved_by, approved_at FROM design_system_versions \
         WHERE system_id = $1 AND project_id = $2 ORDER BY version DESC",
    )
    .bind(system.id)
    .bind(project(call)?)
    .fetch_all(&mut *tx)
    .await?;
    let versions: Vec<Value> = versions
        .into_iter()
        .map(
            |(version, created_by, created_at, approved_by, approved_at)| {
                json!({
                    "version": version, "createdBy": created_by, "createdAt": iso(created_at),
                    "approvedBy": approved_by, "approvedAt": approved_at.map(iso),
                })
            },
        )
        .collect();
    ok(json!({ "versions": versions }))
}

/// Only a person with the project's admin role says a version is good.
pub(super) async fn approve(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::ManageProjectSettings)?;
    let body = call.body()?;
    let body = requests::object(&body, &["version"], &[]).ok_or(Stop::Node)?;
    let version = requests::integer(&body["version"], 1).ok_or(Stop::Node)?;
    let id = Uuid::parse_str(call.param("system_id")).map_err(|_| Stop::Node)?;
    let (pool, org, user) = (call.state.pool(), &call.access.org_id, &call.access.user_id);
    let approved = systems::approve(pool, org, project(call)?, id, version, user).await?;
    ok(record(call, &approved.ok_or(Stop::Node)?).await?)
}

/// Whoever designs chooses what with; a project's own system is its default, and taking it or leaving it
/// is the admin's call.
pub(super) async fn activate(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let body = requests::object(&body, &["id"], &[]).ok_or(Stop::Node)?;
    let id = requests::text(&body["id"], 1, 100).ok_or(Stop::Node)?;
    let (pool, org) = (call.state.pool(), &call.access.org_id);
    let project = project(call)?;
    let chosen = if is_shipped_system(id) {
        None
    } else {
        Some(find(call, id).await?)
    };
    if !can(call.access.role, Action::ManageProjectSettings) {
        let mut needs_admin = chosen.is_some();
        if !needs_admin {
            let current = systems::active_id(pool, org, project).await?;
            if let Some(current) = current.filter(|current| !is_shipped_system(current)) {
                needs_admin = find(call, &current).await.is_ok();
            }
        }
        if needs_admin {
            return Err(ApiError::forbidden().into());
        }
    }
    if chosen.is_some_and(|system| system.approved_version.is_none()) {
        return Err(Stop::Node);
    }
    systems::set_active(pool, org, project, id, &call.access.user_id).await?;
    ok(json!({ "activeId": id }))
}
