//! `design-import` (`api/import-design.ts`, `import/importer.ts`): which sources this server can import
//! from and why not, and importing one into a new design. A server credential is only ever used for the
//! organizations it was given to.

use axum::http::StatusCode;
use regex::Regex;
use reqwest::Url;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    chat::{Gathered, Missed},
    imports::{self, Imported},
    requests,
    routes::{Answer, Call, Stop},
    Author, NewDesign, Origin,
};
use crate::{
    designs::is_uuid,
    egress::{Egress, EgressOptions},
    error::ApiError,
    permissions::Action,
};

/// At once per organization: each one holds the server waiting on somebody else's.
const MAX_AT_ONCE: usize = 2;
const SOURCES: [&str; 4] = ["url", "repository", "capture", "figma"];

/// The egress imports go out by: the one that takes `*`, as any public host.
fn egress(call: &Call) -> Egress {
    Egress::new(EgressOptions {
        allowed_hosts: call.env.import_hosts.clone(),
        wildcard: true,
        ..EgressOptions::default()
    })
}

/// The server's credential, if this organization was given it.
fn credential<'a>(call: &'a Call, token: Option<&'a String>) -> Option<&'a str> {
    let given = call
        .env
        .credential_orgs
        .iter()
        .any(|slug| slug == call.param("org_slug"));
    token.filter(|_| given).map(String::as_str)
}

/// Why `source` cannot be used here, as `(reason, message)`.
fn unavailable(call: &Call, egress: &Egress, source: &str) -> Option<(&'static str, &'static str)> {
    let host = match source {
        "repository" => Some("api.github.com"),
        "figma" => Some("api.figma.com"),
        "capture" => return None,
        _ => None,
    };
    if !egress.enabled() || host.is_some_and(|host| !egress.allows(host)) {
        let message = "Este servidor no tiene ese destino permitido, así que no se conecta.";
        return Some(("network_disabled", message));
    }
    if source == "figma" && credential(call, call.env.figma_token.as_ref()).is_none() {
        let message = "Este servidor no tiene una credencial de Figma para tu organización.";
        return Some(("credential_missing", message));
    }
    None
}

#[allow(clippy::unused_async)] // every handler is awaited
pub(super) async fn capabilities(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let egress = egress(call);
    let capabilities: Vec<Value> = SOURCES
        .iter()
        .map(|source| match unavailable(call, &egress, source) {
            Some((reason, message)) => json!({
                "source": source, "available": false, "reason": reason, "message": message,
            }),
            None => json!({ "source": source, "available": true }),
        })
        .collect();
    Ok(Answer(
        StatusCode::OK,
        Some(json!({ "capabilities": capabilities })),
    ))
}

enum Asked<'a> {
    Url(&'a str),
    Repository(&'a str, Vec<&'a str>),
    Capture(&'a str),
    Figma(&'a str),
}

/// An https address without credentials.
fn https(value: &Value) -> Option<(&str, Url)> {
    let text = requests::text(value, 1, 2000)?;
    let url = Url::parse(text).ok()?;
    let plain = url.scheme() == "https" && url.username().is_empty() && url.password().is_none();
    plain.then_some((text, url))
}

fn repository_path(path: &str) -> bool {
    path.encode_utf16().count() <= 300
        && !path
            .chars()
            .any(|c| matches!(c, '\\' | '%' | '?' | '#') || c.is_control())
        && path
            .split('/')
            .all(|segment| !matches!(segment, "" | "." | ".."))
}

fn asked(body: &Value) -> Option<Asked<'_>> {
    let shape = |required: &[&str]| requests::object(body, required, &[]);
    match body["source"].as_str()? {
        "url" => Some(Asked::Url(https(&shape(&["source", "url"])?["url"])?.0)),
        "figma" => {
            let (text, url) = https(&shape(&["source", "fileUrl"])?["fileUrl"])?;
            matches!(url.host_str(), Some("figma.com" | "www.figma.com"))
                .then_some(Asked::Figma(text))
        }
        "capture" => {
            let body = shape(&["source", "attachmentId"])?;
            Some(Asked::Capture(requests::text(
                &body["attachmentId"],
                1,
                100,
            )?))
        }
        "repository" => {
            let body = shape(&["source", "repository", "paths"])?;
            let repository = requests::text(&body["repository"], 3, 140)?;
            let name = Regex::new(r"\A[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\z").ok()?;
            let paths = body["paths"].as_array()?;
            if !name.is_match(repository)
                || repository.split('/').any(|part| matches!(part, "." | ".."))
                || !(1..=30).contains(&paths.len())
            {
                return None;
            }
            let paths = paths
                .iter()
                .map(|path| path.as_str().filter(|path| repository_path(path)))
                .collect::<Option<_>>()?;
            Some(Asked::Repository(repository, paths))
        }
        _ => None,
    }
}

/// `(name, path, width, height, conversation)` of an attached file.
type Attached = (String, Option<String>, Option<i32>, Option<i32>, Uuid);

/// Only a file of a conversation of one's own, in this project.
async fn capture(call: &Call, attachment: &str) -> Result<(Imported, Uuid), Stop> {
    let id = Some(attachment)
        .filter(|id| is_uuid(id))
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(ApiError::not_found)?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let found: Option<Attached> = sqlx::query_as(
        "SELECT a.name, a.path, a.width, a.height, c.id FROM attachments a \
         JOIN agent_conversations c ON c.id = a.conversation_id \
         WHERE a.id = $1 AND c.owner_id = $2 AND c.project_id = $3",
    )
    .bind(id)
    .bind(&call.access.user_id)
    .bind(call.project()?)
    .fetch_optional(&mut *tx)
    .await?;
    let (name, path, width, height, conversation) = found.ok_or_else(ApiError::not_found)?;
    let path = path.ok_or_else(ApiError::not_found)?;
    Ok((
        imports::from_capture(&name, &path, width, height),
        conversation,
    ))
}

/// Why this server does not bring what `request` asks for, as `importer.refusal`.
pub(super) fn refusal(call: &Call, request: &Value) -> Option<String> {
    let egress = egress(call);
    let source = request["source"].as_str().unwrap_or_default();
    if let Some((_, message)) = unavailable(call, &egress, source) {
        return Some(message.to_owned());
    }
    let host = match source {
        "url" | "capture" => request["url"].as_str().and_then(|url| {
            let url = Url::parse(url).ok()?;
            url.host_str().map(str::to_owned)
        }),
        "repository" => Some("api.github.com".to_owned()),
        "figma" => Some("api.figma.com".to_owned()),
        _ => None,
    }?;
    if egress.allows(&host) {
        return None;
    }
    let internal = host == "localhost"
        || host.starts_with('[')
        || host.parse::<std::net::IpAddr>().is_ok()
        || [".local", ".internal"]
            .iter()
            .any(|end| host.ends_with(end));
    let code = if internal {
        "address_not_allowed"
    } else {
        "host_not_allowed"
    };
    Some(imports::failure_message(code).to_owned())
}

async fn fetched(call: &Call, asked: Asked<'_>) -> Result<(Imported, Option<Uuid>), Missed> {
    let egress = egress(call);
    let _slot = call.env.imports.take(
        &call.access.org_id,
        MAX_AT_ONCE,
        "this organization is already importing as much as it may at once",
    )?;
    let told = |code| Missed::Source(imports::failure_message(code).to_owned());
    Ok(match asked {
        Asked::Url(url) => (imports::from_url(&egress, url).await.map_err(told)?, None),
        Asked::Repository(repository, paths) => {
            let token = credential(call, call.env.github_token.as_ref());
            let imported = imports::from_repository(&egress, repository, &paths, token).await;
            (imported.map_err(told)?, None)
        }
        Asked::Figma(url) => {
            let token = credential(call, call.env.figma_token.as_ref())
                .ok_or_else(|| told("unauthorized"))?;
            let imported = imports::from_figma(&egress, url, token).await;
            (imported.map_err(told)?, None)
        }
        Asked::Capture(attachment) => {
            let (imported, conversation) = capture(call, attachment)
                .await
                .map_err(|_| ApiError::not_found())?;
            (imported, Some(conversation))
        }
    })
}

/// What `request` asks for, brought.
pub(super) async fn gather(call: &Call, request: &Value) -> Result<Gathered, Missed> {
    let asked = asked(request).ok_or_else(|| ApiError::validation("invalid import"))?;
    let (imported, _) = fetched(call, asked).await?;
    Ok(Gathered {
        title: imported.title,
        files: imported.files,
        notes: imported.notes,
    })
}

/// The design and its files, or neither: a file the store refuses is found out before it is made.
pub(super) async fn keep(
    call: &Call,
    title: &str,
    files: &[(String, String)],
    conversation: Option<Uuid>,
) -> Result<Uuid, ApiError> {
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(path, content)| (path.as_str(), content.as_str()))
        .collect();
    let store = call.store();
    let refused = |error: super::DesignError| ApiError::validation(error.to_string());
    store.assert_storable(&files).map_err(refused)?;
    let project = Uuid::parse_str(&call.access.project_id).map_err(ApiError::internal)?;
    let mut design = NewDesign::new(project, title, "landing", &call.access.user_id);
    design.conversation = conversation;
    // A failure from here on is told, not handed to Node: it would import twice.
    let design = store.create(design).await.map_err(ApiError::internal)?;
    let author = Author::new(&call.access.user_id, Origin::Manual, "Importado");
    for (path, content) in files {
        store
            .write_file(design, path, content, None, &author)
            .await
            .map_err(refused)?;
    }
    Ok(design)
}

pub(super) async fn import(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let asked = asked(&body).ok_or_else(|| ApiError::validation("invalid request"))?;
    let source = body["source"].as_str().unwrap_or_default();
    if let Some((_, message)) = unavailable(call, &egress(call), source) {
        return Err(ApiError::conflict(message).into());
    }
    let (imported, conversation) = fetched(call, asked).await.map_err(|missed| match missed {
        Missed::Source(message) => Stop::from(ApiError::validation(message)),
        Missed::Broken(error) => error.into(),
    })?;
    let design = keep(call, &imported.title, &imported.files, conversation).await?;
    Ok(Answer(
        StatusCode::CREATED,
        Some(json!({ "designId": design, "notes": imported.notes })),
    ))
}
