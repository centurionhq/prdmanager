//! The design systems of the picker (`api/design-systems.ts`, `api/design-system-transfer.ts`): the list of
//! those the server ships and those the project owns, their sample link, and taking one out or bringing
//! one in. What cannot be done as asked is Node's to refuse.

use std::fmt::Write as _;

use axum::http::StatusCode;
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use prdm_design_html::{
    lint::colors_in,
    system::{tokens_to_css, SystemDocument},
};
use serde_json::{json, Value};
use sha2::Sha256;

use super::{
    routes::{ok, Answer, Call, Download, Stop},
    system_files as files,
    system_routes::{cleaned, invalid, strict, string},
    systems::{self, SystemDraft},
};
use crate::{
    designgen::content as shipped,
    designs::{is_shipped_system, iso},
    error::ApiError,
    permissions::Action,
    preview::token,
};

/// How many colors stand for a system in the picker.
const SWATCHES: usize = 6;
const SAMPLE_PREFIX: &str = "/s/";

fn swatches(css: &str) -> Vec<String> {
    colors_in(css)
        .iter()
        .take(SWATCHES)
        .map(|rgb| {
            rgb.split(',').fold("#".to_owned(), |mut hex, channel| {
                let _ = write!(hex, "{:02x}", channel.parse::<u8>().unwrap_or_default());
                hex
            })
        })
        .collect()
}

fn entry(id: &str, name: &str, category: &str, swatches: &[String]) -> Value {
    json!({ "id": id, "name": name, "category": category, "theme": "", "swatches": swatches,
            "source": "shipped", "status": "approved", "version": 1 })
}

/// The stored document of one the server ships, and its name.
pub(crate) fn shipped_document(id: &str) -> Option<(String, Value)> {
    let system = shipped::shipped(id)?;
    let document = serde_json::from_str(shipped::file(&format!("systems/{id}/document.json"))?);
    Some((system.name, document.ok()?))
}

pub(super) fn shipped_detail(id: &str) -> Result<Answer, Stop> {
    let (name, document) = shipped_document(id).ok_or_else(ApiError::not_found)?;
    ok(json!({
        "id": id, "name": name, "category": document["category"], "source": "shipped",
        "status": "approved", "version": 1, "approvedVersion": 1, "document": document,
    }))
}

async fn all(call: &Call) -> Result<Vec<Value>, Stop> {
    let mut all = Vec::new();
    for id in shipped::ids() {
        let (name, document) = shipped_document(id).ok_or_else(ApiError::not_found)?;
        let css = shipped::file(&format!("systems/{id}/tokens.css")).unwrap_or_default();
        let category = document["category"].as_str().unwrap_or_default();
        all.push(entry(id, &name, category, &swatches(css)));
    }
    let (pool, org, project) = (call.state.pool(), &call.access.org_id, call.project()?);
    for system in systems::list(pool, org, project).await? {
        let stored = systems::document(pool, org, project, system.id, system.version).await?;
        let document: SystemDocument = stored
            .and_then(|value| serde_json::from_value(value).ok())
            .ok_or_else(ApiError::not_found)?;
        let status = if system.approved_version == Some(system.version) {
            "approved"
        } else {
            "draft"
        };
        all.push(json!({
            "id": system.id, "name": system.name, "category": system.category, "theme": "",
            "swatches": swatches(&tokens_to_css(&document.tokens)), "source": "project",
            "status": status, "version": system.version,
        }));
    }
    Ok(all)
}

fn unfit_query() -> Stop {
    ApiError::validation("invalid query").into()
}

pub(super) async fn list(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let query = call.query();
    let text = |name: &'static str, max: usize| {
        let value = query.string(name, 0, max)?;
        Ok::<_, Stop>(value.map(str::to_owned))
    };
    let number = |name: &'static str, default: usize| {
        text(name, 20)?.map_or(Ok(default), |value| {
            value.parse::<usize>().map_err(|_| unfit_query())
        })
    };
    let needle = text("q", 100)?.unwrap_or_default().to_lowercase();
    let category = text("category", 60)?;
    let (limit, offset) = (number("limit", 100)?, number("offset", 0)?);
    if !(1..=100).contains(&limit) {
        return Err(unfit_query());
    }
    let all = all(call).await?;
    let matching: Vec<&Value> = all
        .iter()
        .filter(|entry| {
            let name = entry["name"].as_str().unwrap_or_default().to_lowercase();
            name.contains(&needle) && category.as_ref().is_none_or(|c| entry["category"] == **c)
        })
        .collect();
    let mut categories: Vec<&str> = all
        .iter()
        .filter_map(|entry| entry["category"].as_str())
        .filter(|category| !category.is_empty())
        .collect();
    categories.sort_unstable();
    categories.dedup();
    let active = shipped::of_project(call.state.pool(), &call.access.org_id, call.project()?);
    let active = active.await?.map(|system| system.id);
    let total = matching.len();
    let page: Vec<&Value> = matching.into_iter().skip(offset).take(limit).collect();
    ok(json!({ "systems": page, "total": total, "categories": categories, "activeId": active }))
}

/// The document of a shipped system or of the head of one of the project's.
async fn document_of(call: &Call, id: &str) -> Result<SystemDocument, Stop> {
    let value = if is_shipped_system(id) {
        shipped_document(id).ok_or_else(ApiError::not_found)?.1
    } else {
        let (pool, org, project) = (call.state.pool(), &call.access.org_id, call.project()?);
        let id = uuid::Uuid::parse_str(id).map_err(|_| ApiError::not_found())?;
        let system = systems::find(pool, org, project, id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        let stored = systems::document(pool, org, project, id, system.version).await?;
        stored.ok_or_else(ApiError::not_found)?
    };
    Ok(serde_json::from_value(value).map_err(ApiError::internal)?)
}

fn slug(name: &str) -> String {
    let lower = name.to_lowercase();
    let slug = lower
        .split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if slug.is_empty() {
        "design-system".to_owned()
    } else {
        slug
    }
}

pub(super) async fn export(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let query = call.query();
    let format = query.string("format", 0, 20).ok().flatten();
    let format = format
        .filter(|format| matches!(*format, "zip" | "json" | "css" | "tailwind"))
        .ok_or_else(|| ApiError::validation("format must be zip, json, css or tailwind"))?
        .to_owned();
    let document = document_of(call, call.param("system_id")).await?;
    let (content_type, suffix, content) = match format.as_str() {
        "zip" => (
            "application/zip",
            "design-system.zip",
            files::pack(&document)
                .ok_or_else(|| ApiError::internal("the archive could not be written"))?,
        ),
        "json" => (
            "application/json; charset=utf-8",
            "tokens.json",
            files::tokens_to_json(&document.tokens).into_bytes(),
        ),
        "css" => (
            "text/css; charset=utf-8",
            "tokens.css",
            tokens_to_css(&document.tokens).into_bytes(),
        ),
        _ => (
            "text/javascript; charset=utf-8",
            "tailwind.config.js",
            files::tokens_to_tailwind(&document.tokens).into_bytes(),
        ),
    };
    Err(Stop::Download(Download {
        content_type,
        file_name: format!("{}.{suffix}", slug(&document.name)),
        content,
    }))
}

async fn store(call: &Call, document: SystemDocument, origin: &str) -> Result<Value, Stop> {
    let draft = SystemDraft {
        name: document.name.clone(),
        category: document.category.clone(),
        document: serde_json::to_value(&document).map_err(ApiError::internal)?,
    };
    let (pool, org, project) = (call.state.pool(), &call.access.org_id, call.project()?);
    let origin = json!({ "kind": origin });
    let made = systems::create(pool, org, project, &draft, &origin, &call.access.user_id).await?;
    Ok(json!({
        "id": made.id, "name": made.name, "category": made.category, "version": made.version,
        "status": "draft", "origin": made.origin, "approvedVersion": made.approved_version,
        "document": draft.document, "updatedAt": iso(made.updated_at),
    }))
}

fn dry_run(body: &serde_json::Map<String, Value>) -> Result<bool, Stop> {
    match body.get("dryRun") {
        None => Ok(false),
        Some(value) => Ok(value
            .as_bool()
            .ok_or_else(|| invalid("dryRun", "Invalid input: expected boolean"))?),
    }
}

pub(super) async fn import(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let body = strict("", &body, &["archive", "dryRun"])?;
    let archive = string("archive", body.get("archive"), (0, usize::MAX))?;
    let preview = dry_run(body)?;
    let refused = |message: &'static str| Stop::from(ApiError::validation(message));
    let unreadable = || refused("not a design system archive");
    let archive = STANDARD.decode(archive).map_err(|_| unreadable())?;
    if archive.len() > files::MAX_ARCHIVE_BYTES {
        return Err(refused("the archive is too large"));
    }
    let value = files::unpack(&archive).ok_or_else(unreadable)?;
    if preview {
        return ok(json!({ "document": cleaned(value)? }));
    }
    let created = store(call, cleaned(value)?, "import").await?;
    Ok(Answer(StatusCode::CREATED, Some(created)))
}

/// `designSystemFileNameSchema`: no path, nothing that could start a line of a prompt.
fn is_file_name(name: &str) -> bool {
    (1..=100).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b' ' | b'-'))
}

pub(super) async fn from_files(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let body = strict("", &body, &["name", "files", "dryRun"])?;
    let name = string("name", body.get("name"), (1, 80))?;
    let given = body.get("files").and_then(Value::as_array);
    let given = given.ok_or_else(|| invalid("files", "Invalid input: expected array"))?;
    if given.is_empty() {
        let message = "Too small: expected array to have >=1 items";
        return Err(invalid("files", message).into());
    }
    if given.len() > 5 {
        let message = "Too big: expected array to have <=5 items";
        return Err(invalid("files", message).into());
    }
    let mut uploaded = Vec::new();
    for (at, file) in given.iter().enumerate() {
        let path = format!("files.{at}");
        let file = strict(&path, file, &["name", "content"])?;
        let named = format!("{path}.name");
        let file_name = string(&named, file.get("name"), (1, 100))?;
        if !is_file_name(file_name) {
            return Err(invalid(&named, "Invalid string: must match pattern").into());
        }
        let content = string(
            &format!("{path}.content"),
            file.get("content"),
            (0, 100_000),
        )?;
        uploaded.push((file_name.to_owned(), content.to_owned()));
    }
    let preview = dry_run(body)?;
    let (document, unrecognized) =
        files::from_files(name, &uploaded).map_err(ApiError::validation)?;
    let document = document
        .cleaned()
        .map_err(|error| ApiError::validation(format!("invalid design system: {error}")))?;
    if preview {
        return ok(json!({ "files": files::describe(&uploaded), "document": document }));
    }
    let system = store(call, document, "files").await?;
    let body = json!({ "system": system, "unrecognized": unrecognized });
    Ok(Answer(StatusCode::CREATED, Some(body)))
}

/// The token of a preview link, signed with the key of its `purpose` (`preview/*-token.ts`).
pub(super) fn signed(claims: &Value, purpose: &str, secret: &str) -> Option<String> {
    let mac = |key: &[u8], message: &[u8]| {
        let mut mac = Hmac::<Sha256>::new_from_slice(key).ok()?;
        mac.update(message);
        Some(mac.finalize().into_bytes())
    };
    let url = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let payload = url.encode(serde_json::to_vec(claims).ok()?);
    let key = mac(secret.as_bytes(), purpose.as_bytes())?;
    let signature = url.encode(mac(&key, payload.as_bytes())?);
    Some(format!("{payload}.{signature}"))
}

pub(super) async fn preview(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let id = call.param("system_id");
    if !is_shipped_system(id) {
        document_of(call, id).await?;
    }
    let settings = call.state.settings();
    let origin = settings.preview_origin.as_deref().ok_or_else(|| {
        ApiError::conflict("design previews are not configured on this server (PRDM_PREVIEW_URL)")
    })?;
    let expires_at = token::expiry(chrono::Utc::now().timestamp_millis());
    let claims = json!({
        "org": call.param("org_slug"), "project": call.param("project_slug"), "system": id,
        "user": call.access.user_id, "expiresAt": expires_at,
    });
    let purpose = "prdm:design-system-preview:v1";
    let signed = signed(&claims, purpose, &settings.secret)
        .ok_or_else(|| ApiError::internal("the link could not be signed"))?;
    let expires = chrono::DateTime::from_timestamp_millis(expires_at)
        .map(iso)
        .ok_or_else(|| ApiError::internal("an expiry out of range"))?;
    ok(json!({ "url": format!("{origin}{SAMPLE_PREFIX}{signed}"), "expiresAt": expires }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_shipped_system_has_its_name_and_document() {
        assert!(!shipped::ids().is_empty());
        for id in shipped::ids() {
            assert!(shipped_document(id).is_some(), "{id}");
        }
    }
}
