//! The project engine over Postgres (SDD-178), as `engine/pg-project-engine.ts`: scan, drift input,
//! and the transaction every write runs in.

mod refresh;
mod writes;

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, PoisonError},
};

use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::{types::Json, PgConnection, PgPool, Postgres, Transaction};
use tokio::sync::OwnedMutexGuard;
use uuid::Uuid;

use crate::{
    rules::lifecycle::Grandfathered,
    store::{self, StoreError},
};

pub use refresh::{acknowledge, drift_input, inspect, refresh, scan, GovernedRef, RefreshReport};

/// A project has no folder on disk: its documents always live under this.
pub const DOCS_DIR: &str = "docs";

/// What the engine needs of a row of `projects`.
#[derive(Debug, Clone)]
pub struct Project {
    pub org_id: String,
    pub id: Uuid,
    /// The id of its graph.
    pub graph_project_id: String,
    pub name: String,
    pub grandfathered: Vec<Grandfathered>,
    pub hash_algo_version: i32,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Settings {
    lifecycle: Lifecycle,
    hash_algo_version: Option<i32>,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Lifecycle {
    grandfathered: Vec<Grandfathered>,
}

impl Project {
    /// The project of an organization. Take both ids from an access extractor.
    ///
    /// # Errors
    /// If it is not there, its settings do not hold or the database fails.
    pub async fn load(pool: &PgPool, org_id: &str, id: Uuid) -> Result<Self, StoreError> {
        let mut tx = store::tenant(pool, org_id).await?;
        let row: Option<(String, String, Json<Value>)> =
            sqlx::query_as("SELECT graph_project_id, name, settings FROM projects WHERE id = $1")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        let (graph_project_id, name, Json(settings)) =
            row.ok_or_else(|| StoreError::Refused(format!("project {id} not found")))?;
        let settings = Settings::deserialize(settings)
            .map_err(|error| StoreError::Refused(format!("invalid project settings: {error}")))?;
        Ok(Self {
            org_id: org_id.to_owned(),
            id,
            graph_project_id,
            name,
            grandfathered: settings.lifecycle.grandfathered,
            hash_algo_version: settings.hash_algo_version.unwrap_or(1),
        })
    }
}

/// One write of a project at a time in this process: without it, those waiting for the advisory lock
/// would each hold a connection of the pool.
static QUEUES: LazyLock<Mutex<HashMap<Uuid, Arc<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(Mutex::default);

async fn queue(project: Uuid) -> OwnedMutexGuard<()> {
    let queue = QUEUES
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(project)
        .or_default()
        .clone();
    queue.lock_owned().await
}

/// Server-managed fields written to a `collab` document: whoever holds the live editor applies them
/// to it after the commit.
#[derive(Debug, Clone)]
pub struct LiveDocSync {
    pub document_id: Uuid,
    pub fields: Map<String, Value>,
}

/// A transaction that writes a project, under the advisory lock Node takes too. Dropping it rolls
/// everything back.
pub struct EngineTx {
    tx: Transaction<'static, Postgres>,
    project: Project,
    live_doc_syncs: Vec<LiveDocSync>,
    _turn: OwnedMutexGuard<()>,
}

impl EngineTx {
    /// # Errors
    /// If the database fails.
    pub async fn begin(pool: &PgPool, project: Project) -> Result<Self, StoreError> {
        let turn = queue(project.id).await;
        let mut tx = store::tenant(pool, &project.org_id).await?;
        store::lock_project(&mut tx, project.id).await?;
        Ok(Self {
            tx,
            project,
            live_doc_syncs: Vec::new(),
            _turn: turn,
        })
    }

    #[must_use]
    pub fn project(&self) -> &Project {
        &self.project
    }

    /// The connection of the transaction, for the store functions.
    pub fn conn(&mut self) -> &mut PgConnection {
        &mut self.tx
    }

    /// Commits, and returns what is left to apply to the live documents.
    ///
    /// # Errors
    /// If the database fails; nothing was written then.
    pub async fn commit(self) -> Result<Vec<LiveDocSync>, StoreError> {
        self.tx.commit().await?;
        Ok(self.live_doc_syncs)
    }
}
