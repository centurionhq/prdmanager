//! `.../designs/:designId/exports`, `.../handoff` and `.../preview` (`api/export-design.ts` and
//! `api/design-preview.ts`); the download of a file is in `crate::files`. Whoever can see the project can export from it; a video, only who may
//! edit it.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
};

use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use prdm_export::{
    export,
    render::{Draw, Renderer},
    Cancel, Format, Request,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::types::Json as Stored;
use uuid::Uuid;

use super::jobs::{self, ExportRequest, FileMeta, Refused, FORMATS};
use crate::{
    auth::ProjectAccess,
    design::source,
    designs::{is_uuid, iso},
    error::ApiError,
    jobs::{Job, Queue},
    permissions::{can, Action},
    preview::{token, PATH_PREFIX},
    state::AppState,
};

const DESIGN: &str =
    "/api/app/organizations/{org_slug}/projects/{project_slug}/designs/{design_id}";
/// `DESIGN_PREVIEW_PATHS_MAX`.
const PREVIEW_PATHS_MAX: usize = 50;
/// Packages made at once per organization for the link: each holds the whole design in memory.
const MAX_LINKS_AT_ONCE: usize = 2;
/// `DEFAULT_LIST_LIMIT` of the jobs.
const LIST_LIMIT: i64 = 50;

type Params = Path<HashMap<String, String>>;
type Draws = Extension<Arc<Renderer>>;
type Links = Extension<Arc<Mutex<HashMap<String, usize>>>>;

pub(super) fn router(renderer: Arc<Renderer>) -> Router<AppState> {
    let exports = format!("{DESIGN}/exports");
    let one = format!("{exports}/{{job_id}}");
    Router::new()
        .route(&exports, get(list).post(create))
        .route(&one, get(read))
        .route(&format!("{one}/cancel"), post(cancel))
        .route(&format!("{one}/retry"), post(retry))
        .route(&format!("{DESIGN}/handoff"), get(handoff))
        .route(&format!("{DESIGN}/preview"), post(preview))
        .route_layer(Extension(renderer))
        .route_layer(Extension(Arc::new(Mutex::new(
            HashMap::<String, usize>::new(),
        ))))
}

/// A design of this project; anything else is not found.
async fn find_design(
    state: &AppState,
    access: &ProjectAccess,
    params: &HashMap<String, String>,
) -> Result<(Uuid, source::Head), ApiError> {
    access.require(Action::View)?;
    let id = params
        .get("design_id")
        .filter(|id| is_uuid(id))
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(ApiError::not_found)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let head = source::head(&mut tx, id)
        .await?
        .filter(|head| head.project_id.to_string() == access.project_id)
        .ok_or_else(ApiError::not_found)?;
    Ok((id, head))
}

/// An export of this very design; anything else is not found.
async fn find_export(
    state: &AppState,
    access: &ProjectAccess,
    params: &HashMap<String, String>,
) -> Result<(Job, source::Head), ApiError> {
    let (design, head) = find_design(state, access, params).await?;
    let id = params
        .get("job_id")
        .filter(|id| is_uuid(id))
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(ApiError::not_found)?;
    let job = Queue::new(state.pool().clone(), &access.org_id)
        .find(id)
        .await?
        .filter(|job| job.kind == "export" && job.design_id == design)
        .ok_or_else(ApiError::not_found)?;
    Ok((job, head))
}

async fn files(
    state: &AppState,
    org: &str,
    jobs: &[Uuid],
) -> Result<HashMap<Uuid, FileMeta>, ApiError> {
    let mut tx = state.tenant(org).await?;
    let found: Vec<FileMeta> = sqlx::query_as(
        "SELECT job_id, file_name, bytes, notes, expires_at FROM design_exports \
         WHERE job_id = ANY($1) AND expires_at > now()",
    )
    .bind(jobs)
    .fetch_all(&mut *tx)
    .await?;
    Ok(found.into_iter().map(|file| (file.job_id, file)).collect())
}

/// `toExportJob`.
fn view(job: &Job, file: Option<&FileMeta>) -> Value {
    // A finished job without a file had one that expired.
    let status = if job.status == "succeeded" && file.is_none() {
        "expired"
    } else {
        &job.status
    };
    json!({
        "id": job.id,
        "designId": job.design_id,
        "format": job.request.get("format"),
        "status": status,
        "errorCode": job.error_code,
        "fileName": file.map(|file| &file.file_name),
        "bytes": file.map(|file| file.bytes),
        "notes": file.map_or_else(Vec::new, |file| file.notes.0.clone()),
        "createdAt": iso(job.created_at),
        "finishedAt": job.finished_at.map(iso),
        "expiresAt": file.map(|file| iso(file.expires_at)),
    })
}

async fn viewed(state: &AppState, org: &str, job: &Job) -> Result<Json<Value>, ApiError> {
    let files = files(state, org, &[job.id]).await?;
    Ok(Json(json!({ "export": view(job, files.get(&job.id)) })))
}

/// What the renderer of this machine can do now: drawing, and recording.
async fn abilities(renderer: Arc<Renderer>) -> Result<(bool, bool), ApiError> {
    tokio::task::spawn_blocking(move || {
        let draws = renderer.available();
        (draws, draws && renderer.can_record())
    })
    .await
    .map_err(ApiError::internal)
}

/// Why this format cannot be had, as `(reason, message)`.
fn unavailable(
    format: &str,
    head: &source::Head,
    access: &ProjectAccess,
    (draws, records): (bool, bool),
) -> Option<(&'static str, &'static str)> {
    let video = format == "webm";
    let needs_renderer = ["png", "pdf", "pptx", "webm"].contains(&format);
    if video && !can(access.role, Action::EditDocument) {
        Some((
            "needs_edit",
            "Solo quien puede editar el proyecto exporta video.",
        ))
    } else if format == "pptx" && head.kind != "deck" {
        Some((
            "not_a_deck",
            "Solo una presentación se exporta a este formato.",
        ))
    } else if format == "markdown" && head.document_id.is_none() {
        Some((
            "no_document",
            "El diseño no está asociado a ningún documento.",
        ))
    } else if needs_renderer && !(if video { records } else { draws }) {
        Some((
            "isolation_unavailable",
            if video {
                "Exportar video está deshabilitado: falta aislamiento."
            } else {
                "Este servidor no puede dibujar el diseño de forma aislada, así que no lo dibuja."
            },
        ))
    } else {
        None
    }
}

async fn list(
    State(state): State<AppState>,
    access: ProjectAccess,
    Extension(renderer): Draws,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    let (design, head) = find_design(&state, &access, &params).await?;
    let mut tx = state.tenant(&access.org_id).await?;
    let jobs: Vec<Job> = sqlx::query_as(
        "SELECT id, org_id, design_id, status::text AS status, kind, request, attempt, max_attempts, \
         error_code, cancel_requested, requested_by, created_at, started_at, finished_at \
         FROM agent_jobs WHERE design_id = $1 AND kind = 'export' ORDER BY created_at DESC, id DESC LIMIT $2",
    )
    .bind(design)
    .bind(LIST_LIMIT)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    let ids: Vec<Uuid> = jobs.iter().map(|job| job.id).collect();
    let files = files(&state, &access.org_id, &ids).await?;
    let abilities = abilities(renderer).await?;
    let capabilities: Vec<Value> = FORMATS
        .iter()
        .map(
            |format| match unavailable(format, &head, &access, abilities) {
                Some((reason, message)) => {
                    json!({ "format": format, "available": false, "reason": reason, "message": message })
                }
                None => json!({ "format": format, "available": true }),
            },
        )
        .collect();
    let exports: Vec<Value> = jobs
        .iter()
        .map(|job| view(job, files.get(&job.id)))
        .collect();
    Ok(Json(
        json!({ "capabilities": capabilities, "exports": exports }),
    ))
}

async fn ask(
    state: &AppState,
    access: &ProjectAccess,
    renderer: Arc<Renderer>,
    design: Uuid,
    head: &source::Head,
    request: &ExportRequest,
) -> Result<Response, ApiError> {
    if request.format == "webm" && !can(access.role, Action::EditDocument) {
        return Err(ApiError::forbidden());
    }
    let abilities = abilities(renderer).await?;
    if let Some((_, message)) = unavailable(&request.format, head, access, abilities) {
        return Err(ApiError::conflict(message));
    }
    let job = jobs::enqueue(
        state.pool(),
        &access.org_id,
        design,
        request,
        &access.user_id,
    )
    .await
    .map_err(|refused| match refused {
        Refused::Busy => ApiError::conflict("this design already has an export queued or running"),
        Refused::QueueFull(message) | Refused::DailyLimit(message) => {
            ApiError::rate_limited_because(message)
        }
        Refused::Database(error) => error.into(),
    })?;
    Ok((
        StatusCode::ACCEPTED,
        Json(json!({ "export": view(&job, None) })),
    )
        .into_response())
}

async fn create(
    State(state): State<AppState>,
    access: ProjectAccess,
    Extension(renderer): Draws,
    Path(params): Params,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (design, head) = find_design(&state, &access, &params).await?;
    let request = serde_json::from_slice(&body)
        .ok()
        .as_ref()
        .and_then(ExportRequest::parse)
        .ok_or_else(|| ApiError::validation("invalid request"))?;
    ask(&state, &access, renderer, design, &head, &request).await
}

async fn read(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    let (job, _) = find_export(&state, &access, &params).await?;
    viewed(&state, &access.org_id, &job).await
}

async fn cancel(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    let (job, _) = find_export(&state, &access, &params).await?;
    if job.requested_by != access.user_id && !can(access.role, Action::EditDocument) {
        return Err(ApiError::forbidden());
    }
    let job = Queue::new(state.pool().clone(), &access.org_id)
        .request_cancel(job.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    viewed(&state, &access.org_id, &job).await
}

async fn retry(
    State(state): State<AppState>,
    access: ProjectAccess,
    Extension(renderer): Draws,
    Path(params): Params,
) -> Result<Response, ApiError> {
    let (job, head) = find_export(&state, &access, &params).await?;
    if job.status == "queued" || job.status == "running" {
        return Err(ApiError::conflict("this export is still in progress"));
    }
    let request = ExportRequest::parse(&job.request)
        .ok_or_else(|| ApiError::internal("a stored export request does not parse"))?;
    ask(&state, &access, renderer, job.design_id, &head, &request).await
}

/// A downloaded file: named by this server, never shown in the page, allowed to run and load nothing.
fn attachment(file_name: &str, media_type: &str, content: Vec<u8>) -> Response {
    (
        [
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{file_name}\""),
            ),
            (header::CONTENT_TYPE, media_type.to_owned()),
            (header::CACHE_CONTROL, "private, no-store".to_owned()),
            (
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'".to_owned(),
            ),
        ],
        content,
    )
        .into_response()
}

/// A place among the packages an organization is preparing, given back when dropped.
struct Slot(Arc<Mutex<HashMap<String, usize>>>, String);

impl Slot {
    fn take(open: &Arc<Mutex<HashMap<String, usize>>>, org: &str) -> Option<Self> {
        let mut running = open.lock().unwrap_or_else(PoisonError::into_inner);
        let count = running.entry(org.to_owned()).or_default();
        (*count < MAX_LINKS_AT_ONCE).then(|| {
            *count += 1;
            Self(open.clone(), org.to_owned())
        })
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        let mut running = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(count) = running.get_mut(&self.1) {
            *count -= 1;
            if *count == 0 {
                running.remove(&self.1);
            }
        }
    }
}

/// The link a person adds to the PRD: the package of the design as it is now, made when followed.
async fn handoff(
    State(state): State<AppState>,
    access: ProjectAccess,
    Extension(open): Links,
    Path(params): Params,
) -> Result<Response, ApiError> {
    let (design, _) = find_design(&state, &access, &params).await?;
    let slot = Slot::take(&open, &access.org_id).ok_or_else(|| {
        ApiError::rate_limited_because(
            "this organization is already preparing as many packages as it may at once",
        )
    })?;
    let source = source::load(state.pool(), &access.org_id, design)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let made = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let renderer = Renderer::unavailable();
        let renderer: &dyn Draw = &renderer;
        export(
            renderer,
            &source.design,
            &Request::new(Format::Handoff),
            &Cancel::new(),
        )
    })
    .await
    .map_err(ApiError::internal)?
    .map_err(|_| ApiError::conflict("this design cannot be packaged"))?;
    Ok(attachment(&made.file_name, made.media_type, made.content))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewBody {
    path: Option<String>,
    paths: Option<Vec<String>>,
    revision: Option<i32>,
    approved: Option<bool>,
}

fn preview_body(body: &[u8]) -> Option<PreviewBody> {
    let value: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(body).ok()?
    };
    if value.as_object()?.values().any(Value::is_null) {
        return None;
    }
    let body: PreviewBody = serde_json::from_value(value).ok()?;
    let short = |path: &String| path.encode_utf16().count() <= 200;
    let valid = body.path.as_ref().is_none_or(short)
        && body.paths.as_ref().is_none_or(|paths| {
            (1..=PREVIEW_PATHS_MAX).contains(&paths.len()) && paths.iter().all(short)
        })
        && (body.path.is_none() || body.paths.is_none())
        && body.revision.is_none_or(|revision| revision > 0)
        && body.approved != Some(false)
        && (body.approved.is_none() || body.revision.is_some());
    valid.then_some(body)
}

fn is_screen(path: &str) -> bool {
    // Node compares the extension by its exact case.
    path.rsplit_once('.').is_some_and(|(_, end)| end == "html")
}

/// The signed, short lived address of one screen on the preview origin, or of several of one
/// revision. The listener checks the access again on every load.
async fn preview(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let body = preview_body(&body).ok_or_else(|| ApiError::validation("invalid request body"))?;
    let (design, head) = find_design(&state, &access, &params).await?;
    let settings = state.settings();
    let origin = settings.preview_origin.as_deref().ok_or_else(|| {
        ApiError::conflict("design previews are not configured on this server (PRDM_PREVIEW_URL)")
    })?;
    let number = body.revision.unwrap_or(head.revision);
    let mut tx = state.tenant(&access.org_id).await?;
    let files: Option<Stored<Vec<crate::design::FileMeta>>> = sqlx::query_scalar(
        "SELECT files FROM design_revisions WHERE design_id = $1 AND number = $2",
    )
    .bind(design)
    .bind(number)
    .fetch_optional(&mut *tx)
    .await?;
    drop(tx);
    let screens: Vec<String> =
        files.map_or_default(|files| files.0.into_iter().map(|file| file.path).collect());
    let several = body.paths.is_some();
    let asked = body
        .paths
        .unwrap_or_else(|| vec![body.path.unwrap_or_else(|| "index.html".into())]);
    if !asked
        .iter()
        .all(|screen| is_screen(screen) && screens.contains(screen))
    {
        return Err(ApiError::not_found());
    }
    let expires_at = token::expiry(chrono::Utc::now().timestamp_millis());
    let claims = token::Claims {
        org: params.get("org_slug").cloned().unwrap_or_default(),
        project: params.get("project_slug").cloned().unwrap_or_default(),
        design: design.to_string(),
        revision: number,
        user: access.user_id.clone(),
        pinned: body.approved,
        expires_at,
    };
    let signed = token::sign(&claims, &settings.secret);
    let url = |screen: &str| format!("{origin}{PATH_PREFIX}{signed}/{screen}");
    let expires = chrono::DateTime::from_timestamp_millis(expires_at)
        .map(iso)
        .ok_or_else(|| ApiError::internal("an expiry out of range"))?;
    Ok(Json(if several {
        let urls: Vec<Value> = asked
            .iter()
            .map(|screen| json!({ "path": screen, "url": url(screen) }))
            .collect();
        json!({ "urls": urls, "revision": number, "expiresAt": expires })
    } else {
        let first = asked.first().map_or_default(|screen| url(screen));
        json!({ "url": first, "revision": number, "expiresAt": expires })
    }))
}

/// Why this format of the design cannot be had here, as the person reads it (`exporter.refusal`).
pub(super) async fn refusal(
    state: &AppState,
    access: &ProjectAccess,
    renderer: Arc<Renderer>,
    design: Uuid,
    format: &str,
) -> Result<Option<String>, ApiError> {
    let params = HashMap::from([("design_id".to_owned(), design.to_string())]);
    let (_, head) = find_design(state, access, &params).await?;
    let abilities = abilities(renderer).await?;
    Ok(unavailable(format, &head, access, abilities).map(|(_, message)| message.to_owned()))
}

/// Queues an export of the design, as the app's own route: the id of its job.
pub(super) async fn queue(
    state: &AppState,
    access: &ProjectAccess,
    renderer: Arc<Renderer>,
    design: Uuid,
    request: &serde_json::Value,
) -> Result<String, ApiError> {
    let params = HashMap::from([("design_id".to_owned(), design.to_string())]);
    let (_, head) = find_design(state, access, &params).await?;
    let request =
        ExportRequest::parse(request).ok_or_else(|| ApiError::validation("invalid request"))?;
    let answer = ask(state, access, renderer, design, &head, &request).await?;
    let body = axum::body::to_bytes(answer.into_body(), MAX_ANSWER)
        .await
        .map_err(ApiError::internal)?;
    let body: serde_json::Value = serde_json::from_slice(&body).map_err(ApiError::internal)?;
    Ok(body["export"]["id"].as_str().unwrap_or_default().to_owned())
}

const MAX_ANSWER: usize = 64 * 1024;
