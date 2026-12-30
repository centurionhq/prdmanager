//! `prdm-server graph-rebuild`, as `npm run graph:rebuild`: the graph is derived from Postgres, so this
//! republishes every project of every organization into a graph store that starts empty or was lost.
//! It only reads Postgres (role `prdm_app`), so it can run while a server is up.

use sqlx::PgPool;
use uuid::Uuid;

use super::Result;
use crate::{
    engine::{self, Project},
    store::{self, graph::GraphPublisher},
};

#[derive(Debug, Default)]
pub struct GraphRebuild {
    pub rebuilt: usize,
    /// `<project id>: <error>` for each project that could not be published; the others still are.
    pub failed: Vec<String>,
}

/// # Errors
/// If the organizations or their projects cannot be listed.
pub async fn rebuild(
    pool: &PgPool,
    graph: &GraphPublisher,
    mut log: impl FnMut(&str),
) -> Result<GraphRebuild> {
    let mut result = GraphRebuild::default();
    let orgs: Vec<String> = sqlx::query_scalar("SELECT id FROM organization ORDER BY id")
        .fetch_all(pool)
        .await?;
    for org in orgs {
        let mut tx = store::tenant(pool, &org).await?;
        let projects: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM projects")
            .fetch_all(&mut *tx)
            .await?;
        tx.commit().await?;
        for id in projects {
            let published = async {
                let project = Project::load(pool, &org, id).await?;
                engine::republish(pool, graph, &project).await
            };
            match published.await {
                Ok(()) => {
                    result.rebuilt += 1;
                    log(&format!("{id}: published"));
                }
                Err(error) => result.failed.push(format!("{id}: {error}")),
            }
        }
    }
    Ok(result)
}
