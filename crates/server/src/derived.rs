//! What is computed from the documents of a project (SDD-178), with the routes of Node.
//!
//! Scanning and inspecting parse every published document of a project, so only [`LOADS`] requests
//! hold one at once: the memory of a burst is bounded by that and the size of the projects.

pub(crate) mod board;
mod code_refs;
mod drift;
mod overview;

use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::Router;
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use tokio::sync::{Semaphore, SemaphorePermit};
use uuid::Uuid;

use crate::{
    auth::ProjectAccess,
    engine::{self, Project, RefreshReport},
    error::ApiError,
    rules::{frontmatter_document::ParsedDoc, scan::ScanResult},
    state::AppState,
};

pub(crate) use board::{metrics, readiness};

static LOADS: Semaphore = Semaphore::const_new(2);

pub(crate) fn router() -> Router<AppState> {
    drift::router()
        .merge(board::router())
        .merge(overview::router())
        .merge(code_refs::router())
}

/// Hold it for as long as what was loaded is alive.
pub(crate) async fn permit() -> Result<SemaphorePermit<'static>, ApiError> {
    LOADS.acquire().await.map_err(ApiError::internal)
}

/// How long the project's own reading is kept: it is the same for everyone who may see it.
const KEEP_READING: Duration = Duration::from_secs(60);

type Readings = HashMap<String, (Instant, Value, DateTime<Utc>)>;

static READINGS: LazyLock<Mutex<Readings>> = LazyLock::new(Mutex::default);

/// The project's own work orders and metrics (`connectors/project-source.ts`), as a live board reads
/// them, and when they were read. Take `access` from an extractor or a checked membership.
pub(crate) async fn project_reading(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<(Value, DateTime<Utc>), ApiError> {
    let kept = || READINGS.lock().unwrap_or_else(PoisonError::into_inner);
    let known = kept()
        .get(&access.project_id)
        .filter(|(at, ..)| at.elapsed() < KEEP_READING)
        .map(|(_, data, at)| (data.clone(), *at));
    if let Some(known) = known {
        return Ok(known);
    }
    let read_at = Utc::now();
    let project = project(state, &access.org_id, &access.project_id).await?;
    let metrics = board::metrics(state, &project).await?;
    let _permit = permit().await?;
    let docs = scan(state, &project).await?.docs;
    let statuses: Vec<&str> = docs
        .iter()
        .filter(|doc| doc.frontmatter.get("type").and_then(Value::as_str) == Some("WO"))
        .filter_map(|doc| doc.frontmatter.get("status").and_then(Value::as_str))
        .collect();
    let count = |wanted: &[&str]| statuses.iter().filter(|s| wanted.contains(*s)).count();
    let data = json!({
        "nombre": project.name,
        "ordenes": {
            "total": count(&["pending", "in_progress", "done", "out_of_sync"]),
            "abiertas": count(&["pending", "in_progress", "out_of_sync"]),
            "pendientes": count(&["pending"]),
            "en_curso": count(&["in_progress"]),
            "hechas": count(&["done"]),
            "desactualizadas": count(&["out_of_sync"]),
        },
        "metricas": metrics,
    });
    kept().insert(
        access.project_id.clone(),
        (Instant::now(), data.clone(), read_at),
    );
    Ok((data, read_at))
}

/// Take both ids from an access extractor.
pub(crate) async fn project(
    state: &AppState,
    org_id: &str,
    project_id: &str,
) -> Result<Project, ApiError> {
    let id = Uuid::parse_str(project_id).map_err(ApiError::internal)?;
    Project::load(state.pool(), org_id, id)
        .await
        .map_err(ApiError::internal)
}

pub(crate) async fn scan(state: &AppState, project: &Project) -> Result<ScanResult, ApiError> {
    let mut tx = state.tenant(&project.org_id).await?;
    engine::scan(&mut tx, project)
        .await
        .map_err(ApiError::internal)
}

/// The refresh report as it would be, without writing anything.
pub(crate) async fn inspect(
    state: &AppState,
    project: &Project,
) -> Result<RefreshReport, ApiError> {
    let mut tx = state.tenant(&project.org_id).await?;
    engine::inspect(&mut tx, project)
        .await
        .map_err(ApiError::internal)
}

/// [`inspect`] with the documents it parsed, for the reads that need both.
pub(crate) async fn inspect_with_docs(
    state: &AppState,
    project: &Project,
) -> Result<(RefreshReport, Vec<ParsedDoc>), ApiError> {
    let mut tx = state.tenant(&project.org_id).await?;
    engine::inspect_with_docs(&mut tx, project)
        .await
        .map_err(ApiError::internal)
}
