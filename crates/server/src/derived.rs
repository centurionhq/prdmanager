//! What is computed from the documents of a project (SDD-178), with the routes of Node.
//!
//! Scanning and inspecting parse every published document of a project, so only [`LOADS`] requests
//! hold one at once: the memory of a burst is bounded by that and the size of the projects.

pub(crate) mod board;
mod code_refs;
mod drift;
mod overview;

use axum::Router;
use tokio::sync::{Semaphore, SemaphorePermit};
use uuid::Uuid;

use crate::{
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
