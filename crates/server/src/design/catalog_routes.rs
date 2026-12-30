//! The catalog of a project (`api/catalog.ts`, `catalog-user.ts`, `catalog-approval.ts`): the cards of
//! what ships and of the project's own skills and templates, uploading and reviewing those, keeping a
//! design as a template and starting a design from one. The preview of a template stays in Node.

use std::collections::BTreeMap;

use axum::http::StatusCode;
use prdm_design_html::{deck::without_notes, sanitize::sanitize_html, validate::validate_design};
use serde_json::{json, Value};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};
use uuid::Uuid;

use super::{
    content, requests,
    routes::{ok, Answer, Call, Stop},
    system_library, Author, NewDesign, Origin,
};
use crate::{designs::is_uuid, error::ApiError, permissions::Action, preview::token};

const TYPES: [&str; 3] = ["skill", "template", "prompt"];
const STATUSES: [&str; 4] = ["ready", "needs_provider", "needs_code", "no_content"];
const KINDS: [&str; 9] = [
    "web_prototype",
    "mobile_app",
    "wireframe",
    "dashboard",
    "landing",
    "document",
    "deck",
    "graphic",
    "email",
];
const EXECUTABLE: [&str; 27] = [
    "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "exe", "dll", "so", "dylib", "bin", "jar",
    "py", "rb", "pl", "php", "js", "mjs", "cjs", "ts", "tsx", "jsx", "wasm", "app", "msi", "apk",
];
const MAX_FILES: usize = 10;
const MAX_FILE_BYTES: usize = 64 * 1024;
const MAX_TOTAL_BYTES: usize = 256 * 1024;
const MAX_PER_PROJECT: i64 = 100;
/// The `bodyLimit` of the upload.
const UPLOAD_LIMIT: usize = 3 * MAX_TOTAL_BYTES;

fn card(entry: &Value, note: &str, attribution: &Value) -> Value {
    json!({ "entry": entry, "note": note, "attribution": attribution })
}

fn readable(name: &str) -> String {
    let mut chars = name.chars();
    let first: String = chars
        .next()
        .into_iter()
        .flat_map(char::to_uppercase)
        .collect();
    format!("{first}{}", chars.as_str()).replace('-', " ")
}

/// `localeCompare(…, 'es')` as far as the names of the catalog go: without case or accents, and `ñ`
/// after `n`.
fn spanish(name: &str) -> String {
    name.to_lowercase()
        .replace('ñ', "n\u{7f}")
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect()
}

/// The cards of what ships with the server: what can be used first, within that by name.
fn shipped() -> Vec<Value> {
    let skills = content::skills().iter().map(|skill| {
        let note = if skill.origin == "adapted" {
            "Adaptada del origen a las herramientas de Centurion."
        } else {
            "Escrita para Centurion."
        };
        let entry = json!({
            "id": skill.id, "type": "skill", "name": skill.name, "when": skill.when,
            "kinds": skill.kinds, "tools": skill.tools, "status": skill.status,
            "reason": skill.reason, "origin": skill.origin,
        });
        card(&entry, note, &Value::Null)
    });
    let templates = content::templates().iter().map(|template| {
        let entry = json!({
            "id": template.id, "type": "template", "name": template.name, "when": template.when,
            "kinds": template.kinds, "tools": [], "status": "ready", "reason": null,
            "origin": "adapted",
        });
        let note = "Ejemplo del origen, saneado: no corre scripts ni pide nada afuera.";
        card(&entry, note, &Value::Null)
    });
    // A skill adapted into one of ours is that card; only what is not offered is listed on its own.
    let inventory = content::inventory()
        .into_iter()
        .filter(|skill| skill.status != "ready")
        .filter_map(|skill| {
            let (root, name) = skill.upstream.split_once('/')?;
            let needs: &[&str] = match skill.status.as_str() {
                "needs_provider" => &["proveedor externo"],
                "needs_code" => &["terminal"],
                _ => &[],
            };
            let entry = json!({
                "id": format!("{root}-{name}"), "type": "skill", "name": readable(name),
                "when": "", "kinds": [], "tools": needs, "status": skill.status,
                "reason": skill.reason, "origin": "adapted",
            });
            let note = "Del origen, sin adaptar. No se ofrece al agente.";
            Some(card(&entry, note, &Value::Null))
        });
    let prompts = content::prompts().into_iter().map(|prompt| {
        let image = prompt.surface == "image";
        let (tool, surface, of) = if image {
            ("generar imagen", "imágenes", "imagen")
        } else {
            ("generar video", "video", "video")
        };
        let entry = json!({
            "id": prompt.id, "type": "prompt", "name": prompt.name, "when": "", "kinds": [],
            "tools": [tool], "status": "needs_provider",
            "reason": format!("No hay un proveedor de {surface} autorizado."), "origin": "adapted",
        });
        let note = format!("Prompt de {of} del origen, sin adaptar. No se ofrece al agente.");
        let attribution = json!({
            "author": prompt.author, "license": prompt.license, "source": prompt.source,
        });
        card(&entry, &note, &attribution)
    });
    let mut cards: Vec<Value> = skills
        .chain(templates)
        .chain(inventory)
        .chain(prompts)
        .collect();
    cards.sort_by_cached_key(|card| {
        let entry = &card["entry"];
        (
            entry["status"] != "ready",
            spanish(entry["name"].as_str().unwrap_or_default()),
        )
    });
    cards
}

type Own = (
    String,
    String,
    String,
    String,
    sqlx::types::Json<Value>,
    String,
);

/// The project's approved ones, then what ships.
async fn cards(call: &Call) -> Result<Vec<Value>, Stop> {
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let own: Vec<Own> = sqlx::query_as(
        r#"SELECT c.id::text, c.type, c.name, c.when_to_use, c.kinds, u.name
           FROM user_content c JOIN "user" u ON u.id = c.created_by
           WHERE c.org_id = $1 AND c.project_id = $2::uuid AND c.status = 'approved'
           ORDER BY c.name, c.id"#,
    )
    .bind(&call.access.org_id)
    .bind(&call.access.project_id)
    .fetch_all(&mut *tx)
    .await?;
    let own = own.into_iter().map(|(id, kind, name, when, kinds, by)| {
        let entry = json!({
            "id": id, "type": kind, "name": name, "when": when, "kinds": kinds.0, "tools": [],
            "status": "ready", "reason": null, "origin": "user",
        });
        let note = format!("Propia del proyecto, de {by}, aprobada por un administrador.");
        card(&entry, &note, &Value::Null)
    });
    Ok(own.chain(shipped()).collect())
}

pub(super) async fn list(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let query = call.query();
    let choice = |name, among: &'static [&str]| query.choice(name, among).map_err(Stop::from);
    let kind = choice("type", &TYPES)?;
    let status = choice("status", &STATUSES)?;
    let entries: Vec<Value> = cards(call)
        .await?
        .into_iter()
        .map(|mut card| card["entry"].take())
        .filter(|entry| kind.is_none_or(|kind| entry["type"] == kind))
        .filter(|entry| status.is_none_or(|status| entry["status"] == status))
        .collect();
    ok(json!({ "entries": entries }))
}

pub(super) async fn detail(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let (kind, id) = (call.param("type"), call.param("card_id"));
    let found = cards(call)
        .await?
        .into_iter()
        .find(|card| card["entry"]["type"] == kind && card["entry"]["id"] == id);
    ok(found.ok_or_else(ApiError::not_found)?)
}

/// Bidirectional overrides and isolates, the invisible tag block and the supplementary variation
/// selectors: who approves would not see what the model reads.
fn hidden(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{e0000}'..='\u{e007f}' | '\u{e0100}'..='\u{e01ef}')
    })
}

/// Why a file is not taken, in the words of `problemOf`.
fn problem(skill: bool, path: &str, content: &str) -> Option<&'static str> {
    let segments: Vec<&str> = path.split('/').collect();
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let named = |segment: &&str| {
        segment.starts_with(plain) && segment.chars().all(|c| plain(c) || c == '.' || c == '-')
    };
    let extension = path
        .rsplit_once('.')
        .map_or_else(String::new, |(_, end)| end.to_ascii_lowercase());
    let allowed: &[&str] = if skill {
        &["md", "txt", "html", "css"]
    } else {
        &["html", "css", "svg", "md", "txt"]
    };
    let binary = |c: char| matches!(c, '\0'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{7f}' | '\u{fffd}');
    let executable = EXECUTABLE.contains(&extension.as_str())
        || extension == "command"
        || extension == "desktop"
        || content.starts_with("#!");
    Some(
        if path.contains('\\') || segments.iter().any(|s| s.is_empty() || *s == "..") {
            "sale de la carpeta"
        } else if executable {
            "es ejecutable"
        } else if content.chars().any(binary) {
            "es binario"
        } else if hidden(content) {
            "tiene caracteres ocultos"
        } else if segments.len() > 3
            || path.encode_utf16().count() > 100
            || !segments.iter().all(named)
        {
            "tiene un nombre no admitido"
        } else if !allowed.contains(&extension.as_str()) {
            "no es un archivo de texto admitido"
        } else if skill && content.len() > MAX_FILE_BYTES {
            "pesa más de 64 KB"
        } else {
            return None;
        },
    )
}

pub(super) fn accepts(skill: bool, files: &[(String, String)], deck: bool) -> bool {
    checked(skill, files, deck).is_ok()
}

/// `checkedFiles`: `path → content` to keep, or why none is taken.
fn checked(
    skill: bool,
    files: &[(String, String)],
    deck: bool,
) -> Result<BTreeMap<String, String>, String> {
    if files.len() > MAX_FILES {
        return Err(format!("son más de {MAX_FILES} archivos"));
    }
    let problems: Vec<String> = files
        .iter()
        .filter_map(|(path, content)| {
            let problem = problem(skill, path, content)?;
            let name: String = path.chars().filter(|c| !c.is_control()).take(100).collect();
            Some(format!("{name} {problem}"))
        })
        .collect();
    let nothing = |why: &str| format!("No se cargó nada: {why}");
    if !problems.is_empty() {
        let problems = problems.join("; ");
        return Err(nothing(&format!("{problems}. Mandá sólo texto.")));
    }
    let by_path: BTreeMap<String, String> = files.iter().cloned().collect();
    if by_path.len() != files.len() {
        return Err(nothing("hay dos archivos con el mismo nombre."));
    }
    let required = if skill { "SKILL.md" } else { "index.html" };
    if !by_path.contains_key(required) {
        return Err(nothing(&format!("falta {required}.")));
    }
    let total: usize = files.iter().map(|(_, content)| content.len()).sum();
    if total > MAX_TOTAL_BYTES {
        return Err(nothing("en total pesan más de 256 KB."));
    }
    if skill {
        return Ok(by_path);
    }
    // One screen, its stylesheets embedded and nothing that runs or fetches.
    let mut resources = by_path.clone();
    let source = resources.remove("index.html").unwrap_or_default();
    let html = sanitize_html(&source, "index.html", &resources, &BTreeMap::new());
    if html == prdm_design_html::sanitize::TOO_COMPLEX {
        return Err("index.html es demasiado complejo".to_owned());
    }
    if hidden(&html) {
        return Err(nothing("index.html tiene caracteres ocultos."));
    }
    if html.len() > MAX_TOTAL_BYTES {
        return Err("la plantilla pesa más de 256 KB".to_owned());
    }
    let issues = validate_design(&[("index.html", &html)], deck);
    if !issues.is_empty() {
        let issues: Vec<&str> = issues.iter().take(3).map(|i| i.message.as_str()).collect();
        let issues = issues.join("; ");
        return Err(format!(
            "index.html no se puede usar de plantilla: {issues}"
        ));
    }
    Ok(BTreeMap::from([("index.html".to_owned(), html)]))
}

/// One trimmed line of `1..=max` UTF-16 units.
fn line(value: &Value, max: usize) -> Option<&str> {
    let line = requests::trimmed(value.as_str()?);
    let fits = (1..=max).contains(&line.encode_utf16().count());
    (fits && !line.chars().any(char::is_control)).then_some(line)
}

fn unfit() -> ApiError {
    ApiError::validation("invalid request body")
}

struct Upload<'a> {
    skill: bool,
    name: &'a str,
    when: &'a str,
    kinds: Vec<&'a str>,
    files: Vec<(String, String)>,
}

/// Saves it as pending; one of the same type and name is replaced by a new version.
async fn save(call: &Call, upload: &Upload<'_>) -> Result<(String, i32), Stop> {
    if hidden(upload.name) || hidden(upload.when) {
        let message = "el nombre o cuándo usarla tienen caracteres ocultos";
        return Err(ApiError::validation(message).into());
    }
    let kinds = if upload.kinds.is_empty() {
        vec!["web_prototype"]
    } else {
        upload.kinds.clone()
    };
    let deck = kinds.first() == Some(&"deck");
    let files = checked(upload.skill, &upload.files, deck).map_err(ApiError::validation)?;
    let kind = if upload.skill { "skill" } else { "template" };
    let project = call.project()?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    // One save at a time per project, so two cannot both take the last place.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("prdm:user-content:{project}"))
        .execute(&mut *tx)
        .await?;
    let changed: Option<(String, i32)> = sqlx::query_as(
        "UPDATE user_content SET when_to_use = $4, kinds = $5, files = $6, created_by = $7, \
         status = 'pending', reviewed_by = NULL, reviewed_at = NULL, reason = NULL, updated_at = now(), \
         version = version + 1 WHERE project_id = $1 AND type = $2 AND name = $3 \
         RETURNING id::text, version",
    )
    .bind(project)
    .bind(kind)
    .bind(upload.name)
    .bind(upload.when)
    .bind(sqlx::types::Json(&kinds))
    .bind(sqlx::types::Json(&files))
    .bind(&call.access.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let saved = if let Some(changed) = changed {
        changed
    } else {
        let total: i64 =
            sqlx::query_scalar("SELECT count(*) FROM user_content WHERE project_id = $1")
                .bind(project)
                .fetch_one(&mut *tx)
                .await?;
        if total >= MAX_PER_PROJECT {
            let message =
                format!("El proyecto ya guarda {MAX_PER_PROJECT} skills y plantillas propias.");
            return Err(ApiError::conflict(message).into());
        }
        sqlx::query_as(
            "INSERT INTO user_content (org_id, project_id, type, name, when_to_use, kinds, files, created_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::text, version",
        )
        .bind(&call.access.org_id)
        .bind(project)
        .bind(kind)
        .bind(upload.name)
        .bind(upload.when)
        .bind(sqlx::types::Json(&kinds))
        .bind(sqlx::types::Json(&files))
        .bind(&call.access.user_id)
        .fetch_one(&mut *tx)
        .await?
    };
    let metadata = json!({ "type": kind, "version": saved.1 });
    call.audit(&mut tx, "catalog.submitted", &saved.0, metadata)
        .await?;
    tx.commit().await?;
    Ok(saved)
}

#[allow(clippy::unnecessary_wraps)] // the tail of every handler
fn created(body: &Value) -> Result<Answer, Stop> {
    Ok(Answer(StatusCode::CREATED, Some(body.clone())))
}

fn pending((id, version): (String, i32)) -> Result<Answer, Stop> {
    created(&json!({ "id": id, "status": "pending", "version": version }))
}

fn upload_of(body: &Value) -> Option<Upload<'_>> {
    let body = requests::object(body, &["type", "name", "when", "files"], &["kinds"])?;
    let skill = match body["type"].as_str()? {
        "skill" => true,
        "template" => false,
        _ => return None,
    };
    let kinds = match body.get("kinds") {
        None => Vec::new(),
        Some(kinds) => kinds
            .as_array()
            .filter(|kinds| kinds.len() <= KINDS.len())?
            .iter()
            .map(|kind| kind.as_str().filter(|kind| KINDS.contains(kind)))
            .collect::<Option<_>>()?,
    };
    let files = body["files"]
        .as_array()
        .filter(|files| (1..=100).contains(&files.len()))?
        .iter()
        .map(|file| {
            let file = requests::object(file, &["path", "content"], &[])?;
            let path = requests::text(&file["path"], 0, 300)?;
            Some((path.to_owned(), file["content"].as_str()?.to_owned()))
        })
        .collect::<Option<_>>()?;
    Some(Upload {
        skill,
        name: line(&body["name"], 100)?,
        when: line(&body["when"], 300)?,
        kinds,
        files,
    })
}

pub(super) async fn upload(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    if call.body_len() > UPLOAD_LIMIT {
        let message = "request body exceeds the allowed limit for this endpoint";
        return Err(ApiError::payload_too_large(message).into());
    }
    let body = call.body()?;
    let upload = upload_of(&body).ok_or_else(unfit)?;
    pending(save(call, &upload).await?)
}

pub(super) async fn review(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::ManageProjectSettings)?;
    let body = call.body()?;
    let body = requests::object(&body, &["version", "decision"], &["reason"]).ok_or_else(unfit)?;
    let version = requests::integer(&body["version"], 1).ok_or_else(unfit)?;
    let decision = body["decision"]
        .as_str()
        .filter(|d| matches!(*d, "approved" | "rejected"))
        .ok_or_else(unfit)?;
    let reason = match body.get("reason") {
        None => None,
        Some(reason) => Some(
            Some(requests::trimmed(reason.as_str().ok_or_else(unfit)?))
                .filter(|r| r.encode_utf16().count() <= 500 && !r.contains('\0'))
                .ok_or_else(unfit)?,
        ),
    };
    let id = call.id("content_id")?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let found: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM user_content WHERE id = $1 AND project_id = $2)",
    )
    .bind(id)
    .bind(call.project()?)
    .fetch_one(&mut *tx)
    .await?;
    if !found {
        return Err(ApiError::not_found().into());
    }
    let reviewed: Option<i32> = sqlx::query_scalar(
        "UPDATE user_content SET status = $4, reviewed_by = $5, reviewed_at = now(), reason = $6 \
         WHERE id = $1 AND project_id = $2 AND version = $3 AND status = 'pending' RETURNING version",
    )
    .bind(id)
    .bind(call.project()?)
    .bind(version)
    .bind(decision)
    .bind(&call.access.user_id)
    .bind(reason.filter(|_| decision == "rejected"))
    .fetch_optional(&mut *tx)
    .await?;
    let version =
        reviewed.ok_or_else(|| ApiError::conflict("Cambió o ya se revisó: volvé a leerla."))?;
    let action = format!("catalog.{decision}");
    call.audit(&mut tx, &action, id, json!({ "version": version }))
        .await?;
    tx.commit().await?;
    ok(json!({ "id": id, "status": decision, "version": version }))
}

/// A sanitized copy of a design's screens, pending.
pub(super) async fn save_template(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let body = call.body()?;
    let body = requests::object(&body, &["name"], &["when"]).ok_or_else(unfit)?;
    let name = line(&body["name"], 100).ok_or_else(unfit)?;
    let when = match body.get("when") {
        None => None,
        Some(when) => Some(line(when, 300).ok_or_else(unfit)?),
    };
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let (title, kind): (String, String) =
        sqlx::query_as("SELECT title, kind::text FROM design_projects WHERE id = $1")
            .bind(design.id)
            .fetch_one(&mut *tx)
            .await?;
    let files: Vec<(String, String)> = sqlx::query_as(
        r#"SELECT v.path, v.content
           FROM design_projects d
           JOIN design_revisions r ON r.design_id = d.id AND r.number = d.revision
           CROSS JOIN LATERAL jsonb_array_elements(r.files::jsonb) f
           JOIN design_file_versions v ON v.design_id = d.id AND v.path = f->>'path'
             AND v.version = (f->>'version')::int
           WHERE d.id = $1 AND (v.path = 'index.html' OR v.path ~ '\.(css|svg)$')
           ORDER BY v.path COLLATE "C""#,
    )
    .bind(design.id)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    if !files.iter().any(|(path, _)| path == "index.html") {
        let message = "Este diseño todavía no tiene una pantalla index.html.";
        return Err(ApiError::conflict(message).into());
    }
    // A deck's speaker notes are its author's, not the template's.
    let files = files
        .into_iter()
        .map(|(path, content)| {
            if kind == "deck" && path == "index.html" {
                let clean = without_notes(&content).map_err(|_| {
                    ApiError::internal("the notes of a deck could not be taken off")
                })?;
                Ok((path, clean))
            } else {
                Ok((path, content))
            }
        })
        .collect::<Result<Vec<_>, Stop>>()?;
    let copy = format!("Una copia de «{title}»");
    let copy: Vec<u16> = copy.encode_utf16().take(300).collect();
    let copy = String::from_utf16_lossy(&copy);
    let upload = Upload {
        skill: false,
        name,
        when: when.unwrap_or_else(|| requests::trimmed(&copy)),
        kinds: vec![&kind],
        files,
    };
    pending(save(call, &upload).await?)
}

/// The link of a template's example, on the preview origin (`preview/template-token.ts`): signed with a
/// key of its own, so no other kind of link stands for it.
pub(super) async fn preview_template(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let id = call.param("template_id");
    if !content::templates().iter().any(|t| t.id == id) {
        let mut tx = call.state.tenant(&call.access.org_id).await?;
        let own: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM user_content \
             WHERE id::text = $1 AND project_id = $2 AND type = 'template' AND status = 'approved')",
        )
        .bind(id)
        .bind(call.project()?)
        .fetch_one(&mut *tx)
        .await?;
        if !own {
            return Err(ApiError::not_found().into());
        }
    }
    let settings = call.state.settings();
    let origin = settings.preview_origin.as_deref().ok_or_else(|| {
        ApiError::conflict("design previews are not configured on this server (PRDM_PREVIEW_URL)")
    })?;
    let expires_at = token::expiry(chrono::Utc::now().timestamp_millis());
    let claims = json!({
        "org": call.param("org_slug"), "project": call.param("project_slug"), "template": id,
        "user": call.access.user_id, "expiresAt": expires_at,
    });
    let signed = system_library::signed(&claims, "prdm:template-preview:v1", &settings.secret)
        .ok_or_else(|| ApiError::internal("the link could not be signed"))?;
    ok(json!({ "url": format!("{origin}/t/{signed}") }))
}

/// A new design whose first screen is the template's: a shipped one, or an approved one of the project.
pub(super) async fn use_template(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let id = call.param("template_id");
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let template = match content::templates().iter().find(|t| t.id == id) {
        Some(found) => (
            found.name.clone(),
            found
                .kinds
                .first()
                .cloned()
                .ok_or_else(ApiError::not_found)?,
            found.html.to_owned(),
        ),
        None => sqlx::query_as::<_, (String, String, String)>(
            "SELECT name, kinds->>0, files->>'index.html' FROM user_content \
             WHERE id = $1 AND project_id = $2 AND type = 'template' AND status = 'approved'",
        )
        .bind(Uuid::parse_str(id).map_err(|_| ApiError::not_found())?)
        .bind(call.project()?)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(ApiError::not_found)?,
    };
    let conversation = match call.body()? {
        Value::Null => None,
        body => {
            let body = requests::object(&body, &[], &["conversationId"]).ok_or_else(unfit)?;
            match body.get("conversationId") {
                None => None,
                Some(value) => Some(
                    value
                        .as_str()
                        .filter(|id| is_uuid(id))
                        .and_then(|id| Uuid::parse_str(id).ok())
                        .ok_or_else(unfit)?,
                ),
            }
        }
    };
    let (name, kind, html) = template;
    if let Some(conversation) = conversation {
        // A conversation is its owner's alone: another one is not found, not forbidden.
        let owned: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM agent_conversations \
             WHERE id = $1 AND owner_id = $2 AND project_id = $3)",
        )
        .bind(conversation)
        .bind(&call.access.user_id)
        .bind(call.project()?)
        .fetch_one(&mut *tx)
        .await?;
        if !owned {
            return Err(ApiError::not_found().into());
        }
    }
    drop(tx);
    let store = call.store();
    store.assert_storable(&[("index.html", &html)])?;
    let mut design = NewDesign::new(call.project()?, &name, &kind, &call.access.user_id);
    design.conversation = conversation;
    let design = store.create(design).await?;
    let summary = format!("Desde la plantilla «{name}»");
    let summary: String = summary.chars().take(500).collect();
    let author = Author::new(&call.access.user_id, Origin::Manual, &summary);
    store
        .write_file(design, "index.html", &html, None, &author)
        .await?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    call.audit(&mut tx, "design.created", design, json!({ "template": id }))
        .await?;
    tx.commit().await?;
    created(&json!({ "designId": design, "title": name }))
}
