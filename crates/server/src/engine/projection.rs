//! The outbox of the graph: a write marks the project dirty in its transaction, and after the commit
//! the graph is published from what Postgres holds (`projectIfDirty`).

use std::{
    collections::HashSet,
    panic::AssertUnwindSafe,
    sync::{LazyLock, Mutex},
};

use futures_util::FutureExt;
use sqlx::{Connection, PgConnection, PgPool};

use super::{queue_in, refresh, Project, Queues};
use crate::{
    rules::drift,
    store::{
        self, code_state,
        graph::{GraphPublisher, Snapshot},
        StoreError,
    },
};

/// One publication of a project at a time in this process, so the others wait without a connection.
static QUEUES: Queues = LazyLock::new(Mutex::default);

/// The graph as the committed state of the project says (`buildSnapshot`).
///
/// # Errors
/// If the database fails.
pub async fn snapshot(conn: &mut PgConnection, project: &Project) -> Result<Snapshot, StoreError> {
    let scan = refresh::scan(conn, project).await?;
    let input = refresh::drift_input(conn, project, scan.docs, &HashSet::new()).await?;
    let drift = drift::detect(&input);
    let governed = refresh::with_hashes(drift.governed, &input);
    let commits_window = code_state::baseline_window(conn, project.id).await?;
    Ok(Snapshot {
        docs: input.docs,
        governed,
        review_needed: drift.review_needed,
        commits: input.commits,
        commits_window,
    })
}

async fn run(
    conn: &mut PgConnection,
    graph: &GraphPublisher,
    project: &Project,
    always: bool,
) -> Result<bool, StoreError> {
    let mut tx = conn.begin().await?;
    store::set_org(&mut tx, &project.org_id).await?;
    let (dirty, version): (bool, i64) =
        sqlx::query_as("SELECT graph_dirty, graph_version FROM projects WHERE id = $1")
            .bind(project.id)
            .fetch_one(&mut *tx)
            .await?;
    if !dirty && !always {
        return Ok(false);
    }
    let snapshot = snapshot(&mut tx, project).await?;
    tx.commit().await?;
    graph.publish(project, &snapshot).await?;
    if !always {
        // Only if nothing was written since the snapshot was read.
        let mut tx = conn.begin().await?;
        store::set_org(&mut tx, &project.org_id).await?;
        sqlx::query("UPDATE projects SET graph_dirty = false WHERE id = $1 AND graph_version = $2")
            .bind(project.id)
            .bind(version)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }
    Ok(true)
}

/// Runs `run` under the session lock of the projection, all on the connection that holds it. In its
/// own task: a caller that goes away must not leave a pooled connection with the lock taken.
async fn locked(
    pool: PgPool,
    graph: GraphPublisher,
    project: Project,
    always: bool,
) -> Result<bool, StoreError> {
    let task = tokio::spawn(async move {
        let _turn = queue_in(&QUEUES, project.id).await;
        let mut conn = pool.acquire().await?;
        if let Err(error) = store::lock_projection(&mut conn, project.id).await {
            conn.close_on_drop();
            return Err(error.into());
        }
        // Caught, so that a panic does not send the connection back with its lock.
        let outcome = AssertUnwindSafe(run(&mut conn, &graph, &project, always))
            .catch_unwind()
            .await;
        // A connection that could not unlock is closed, which also frees the lock.
        if store::unlock_projection(&mut conn, project.id)
            .await
            .is_err()
        {
            conn.close_on_drop();
        }
        outcome.unwrap_or_else(|_| Err(StoreError::Refused("graph projection panicked".to_owned())))
    });
    task.await
        .map_err(|error| StoreError::Refused(format!("graph projection died: {error}")))?
}

/// Publishes the graph of the project if a write left it behind, and says whether it did. Cheap when
/// it is not: call it on the read paths too (`recover`).
///
/// # Errors
/// If the database or `FalkorDB` fails; the project stays dirty.
pub async fn project_if_dirty(
    pool: &PgPool,
    graph: &GraphPublisher,
    project: &Project,
) -> Result<bool, StoreError> {
    locked(pool.clone(), graph.clone(), project.clone(), false).await
}

/// Publishes the committed state whether or not it is dirty, and leaves the flags (`graph:rebuild`).
///
/// # Errors
/// If the database or `FalkorDB` fails.
pub async fn republish(
    pool: &PgPool,
    graph: &GraphPublisher,
    project: &Project,
) -> Result<(), StoreError> {
    locked(pool.clone(), graph.clone(), project.clone(), true).await?;
    Ok(())
}
