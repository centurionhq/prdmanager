//! The design systems a project owns (`api/design-system*.ts`).

use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use prdm_design_html::system::SystemDocument;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    requests,
    routes::{ok, Answer, Call, Stop},
    system_library,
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

/// `parseBody`: the first issue of the schema, by its path.
pub(super) fn invalid(path: &str, message: impl std::fmt::Display) -> ApiError {
    ApiError::validation(format!("invalid request body: {path}: {message}"))
}

fn expected(path: &str, kind: &str, value: Option<&Value>) -> ApiError {
    let received = match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    };
    invalid(
        path,
        format!("Invalid input: expected {kind}, received {received}"),
    )
}

/// The body of a `z.strictObject` with `keys`; its fields are checked by whoever reads them first.
pub(super) fn strict<'v>(
    path: &str,
    value: &'v Value,
    keys: &[&str],
) -> Result<&'v serde_json::Map<String, Value>, ApiError> {
    let object = value
        .as_object()
        .ok_or_else(|| expected(path, "object", Some(value)))?;
    match object.keys().find(|key| !keys.contains(&key.as_str())) {
        Some(key) => Err(invalid(path, format!("Unrecognized key: \"{key}\""))),
        None => Ok(object),
    }
}

/// A string of `min..=max` UTF-16 units.
pub(super) fn string<'v>(
    path: &str,
    value: Option<&'v Value>,
    (min, max): (usize, usize),
) -> Result<&'v str, ApiError> {
    let Some(text) = value.and_then(Value::as_str) else {
        return Err(expected(path, "string", value));
    };
    let length = text.encode_utf16().count();
    if length < min {
        let message = format!("Too small: expected string to have >={min} characters");
        return Err(invalid(path, message));
    }
    if length > max {
        let message = format!("Too big: expected string to have <={max} characters");
        return Err(invalid(path, message));
    }
    Ok(text)
}

/// `z.number().int().positive()`.
fn version(path: &str, value: Option<&Value>) -> Result<i32, ApiError> {
    let Some(number) = value.and_then(Value::as_f64) else {
        return Err(expected(path, "number", value));
    };
    if number.fract() != 0.0 {
        return Err(invalid(
            path,
            "Invalid input: expected int, received number",
        ));
    }
    if number <= 0.0 {
        return Err(invalid(path, "Too small: expected number to be >0"));
    }
    value
        .and_then(|value| requests::integer(value, 1))
        .ok_or_else(|| invalid(path, "Too big: expected number to be <=2147483647"))
}

fn project(call: &Call) -> Result<Uuid, Stop> {
    Ok(Uuid::parse_str(&call.access.project_id).map_err(ApiError::internal)?)
}

async fn find(call: &Call, id: &str) -> Result<System, Stop> {
    let id = Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
    let pool = call.state.pool();
    let found = systems::find(pool, &call.access.org_id, project(call)?, id).await?;
    Ok(found.ok_or_else(ApiError::not_found)?)
}

async fn document(call: &Call, id: Uuid, version: i32) -> Result<Value, Stop> {
    let pool = call.state.pool();
    let found = systems::document(pool, &call.access.org_id, project(call)?, id, version).await?;
    Ok(found.ok_or_else(ApiError::not_found)?)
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

/// `cleanDocument`.
pub(super) fn cleaned(value: Value) -> Result<SystemDocument, ApiError> {
    let refused = |error: String| ApiError::validation(format!("invalid design system: {error}"));
    let document: SystemDocument =
        serde_json::from_value(value).map_err(|error| refused(format!(": {error}")))?;
    document.cleaned().map_err(refused)
}

/// A document as it may be stored.
fn draft(value: Value) -> Result<SystemDraft, Stop> {
    let document = cleaned(value)?;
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
        return system_library::shipped_detail(id);
    }
    let system = find(call, id).await?;
    let mut body = record(call, &system).await?;
    body["source"] = "project".into();
    ok(body)
}

pub(super) async fn create(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let body = strict("", &body, &["name", "from"])?;
    let name = string("name", body.get("name"), (1, 80))?;
    let from = body.get("from");
    let from = from
        .map(|from| string("from", Some(from), (1, 100)))
        .transpose()?;
    let mut source = json!({
        "name": name, "category": "", "rules": "", "voice": "", "imageRules": "",
        "tokens": { "color": { "light": {}, "dark": {} }, "typography": {}, "spacing": {},
                    "radius": {}, "shadow": {} },
        "components": [],
    });
    let mut origin = json!({ "kind": "manual" });
    if let Some(from) = from {
        source = if is_shipped_system(from) {
            let shipped = system_library::shipped_document(from);
            shipped.ok_or_else(ApiError::not_found)?.1
        } else {
            let system = find(call, from).await?;
            document(call, system.id, system.version).await?
        };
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
    let mut keys = vec!["expectedVersion"];
    keys.extend(DOCUMENT_KEYS);
    let changes = strict("", &body, &keys)?;
    let expected = version("expectedVersion", changes.get("expectedVersion"))?;
    if changes.len() < 2 {
        return Err(invalid("", "nothing to change").into());
    }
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
    let Some(saved) = saved else {
        return Err(moved(call, id).await?);
    };
    ok(record(call, &saved).await?)
}

/// Why a write at a version wrote nothing.
async fn moved(call: &Call, id: Uuid) -> Result<Stop, Stop> {
    let current = find(call, &id.to_string()).await?;
    let message = format!(
        "the design system is at version {}: read it again",
        current.version
    );
    Ok(ApiError::conflict(message).into())
}

/// Writes an earlier version again as the newest one; by default, the one before the head.
pub(super) async fn undo(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let body = strict("", &body, &["expectedVersion", "version"])?;
    let expected = version("expectedVersion", body.get("expectedVersion"))?;
    let target = match body.get("version") {
        Some(given) => version("version", Some(given))?,
        None => expected - 1,
    };
    if target < 1 || target >= expected {
        let message = "there is no earlier version to go back to";
        return Err(ApiError::validation(message).into());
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
    let body = strict("", &body, &["version"])?;
    let version = version("version", body.get("version"))?;
    let id = Uuid::parse_str(call.param("system_id")).map_err(|_| ApiError::not_found())?;
    let (pool, org, user) = (call.state.pool(), &call.access.org_id, &call.access.user_id);
    let approved = systems::approve(pool, org, project(call)?, id, version, user).await?;
    let Some(approved) = approved else {
        return Err(moved(call, id).await?);
    };
    ok(record(call, &approved).await?)
}

/// Whoever designs chooses what with; a project's own system is its default, and taking it or leaving it
/// is the admin's call.
pub(super) async fn activate(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let id = requests::object(&body, &["id"], &[])
        .and_then(|body| requests::text(&body["id"], 1, 100))
        .ok_or_else(|| ApiError::validation("invalid request body"))?;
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
        let message = "only an approved design system can be the project default";
        return Err(ApiError::conflict(message).into());
    }
    systems::set_active(pool, org, project, id, &call.access.user_id).await?;
    ok(json!({ "activeId": id }))
}
