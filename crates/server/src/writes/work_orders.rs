//! Work orders (`api/project-work-orders.ts`, `documents/publish.ts` and `core/workorders`).

use chrono::Utc;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    engine::{self, EngineTx},
    rules::{frontmatter_ids::today_iso, workorders::generate_work_orders},
    store::StoreError,
};

/// A write refreshes the status of any work order. One with a working copy would need its live
/// editor, which no work order the server makes has: a project that has one is left to Node.
pub(super) async fn has_collab_work_order(
    conn: &mut PgConnection,
    project: Uuid,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM documents \
         WHERE project_id = $1 AND kind = 'WO' AND origin = 'collab')",
    )
    .bind(project)
    .fetch_one(conn)
    .await
}

/// `generateWorkOrders`: creates those still missing for a blueprint and returns how many.
pub(super) async fn generate(tx: &mut EngineTx, blueprint: &str) -> Result<usize, StoreError> {
    let project = tx.project().clone();
    let folder: Option<String> =
        sqlx::query_scalar("SELECT settings->'folders'->>'WO' FROM projects WHERE id = $1")
            .bind(project.id)
            .fetch_one(tx.conn())
            .await?;
    let scan = engine::scan(tx.conn(), &project).await?;
    let generation = generate_work_orders(
        &scan.docs,
        blueprint,
        &project.grandfathered,
        &scan.ids,
        folder.as_deref().unwrap_or("docs/work-orders"),
        &today_iso(Utc::now()),
    )
    .map_err(StoreError::Refused)?;
    for order in &generation.created {
        tx.create_document(&order.path, &order.content).await?;
    }
    engine::refresh(tx).await?;
    Ok(generation.created.len())
}
