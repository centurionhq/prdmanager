//! The comments of a design (`api/design-comments.ts`). Where each anchor stands is worked out on every
//! read, so no change of the screen leaves it stale, and none is ever left out.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use chrono::{DateTime, Utc};
use prdm_design_html::anchors::{Anchor, Reader, Snapshot, State};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    requests,
    routes::{ok, Answer, Call, Stop},
    DesignError, DesignStore,
};
use crate::{designs::iso, error::ApiError, permissions::Action, state::AppState};

/// Comments are never deleted, and each read of the list goes over all of them.
const MAX_PER_DESIGN: i64 = 200;
const PER_USER_PER_MINUTE: u32 = 20;
const PER_DESIGN_PER_MINUTE: u32 = 60;
const MINUTE: Duration = Duration::from_secs(60);

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    path: String,
    anchor: Value,
    snapshot: Value,
    body: String,
    status: String,
    created_by: String,
    author_name: String,
    created_at: DateTime<Utc>,
    resolved_at: Option<DateTime<Utc>>,
    resolved_by: Option<String>,
}

fn anchor_of(anchor: &Value) -> Anchor<'_> {
    Anchor {
        element_id: anchor["elementId"].as_str(),
        slide_id: anchor["slideId"].as_str(),
    }
}

/// Oldest first, or the one of `only`.
pub(crate) async fn read(
    state: &AppState,
    store: &DesignStore,
    org: &str,
    design: Uuid,
    only: Option<Uuid>,
) -> Result<Vec<Value>, DesignError> {
    let failed = |error: ApiError| sqlx::Error::Protocol(error.message().to_owned());
    let mut tx = state.tenant(org).await.map_err(failed)?;
    let rows: Vec<Row> = sqlx::query_as(
        r#"SELECT c.id::text, c.path, c.anchor, c.snapshot, c.body, c.status::text AS status, c.created_by,
                  u.name AS author_name, c.created_at, c.resolved_at, c.resolved_by
           FROM design_comments c JOIN "user" u ON u.id = c.created_by
           WHERE c.design_id = $1 AND ($2::uuid IS NULL OR c.id = $2)
           ORDER BY c.created_at, c.id"#,
    )
    .bind(design)
    .bind(only)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    let mut readers: HashMap<String, Option<String>> = HashMap::new();
    for row in &rows {
        if !readers.contains_key(&row.path) {
            let file = store.read_file(design, &row.path).await?;
            readers.insert(row.path.clone(), file.map(|file| file.content));
        }
    }
    let readers: HashMap<String, Reader> = readers
        .into_iter()
        .map(|(path, content)| (path, Reader::new(content)))
        .collect();
    Ok(rows
        .into_iter()
        .map(|row| {
            let state = match serde_json::from_value::<Snapshot>(row.snapshot) {
                Ok(before) => readers
                    .get(&row.path)
                    .map_or(State::Lost, |r| r.state(anchor_of(&row.anchor), &before)),
                Err(_) => State::Outdated,
            };
            json!({
                "id": row.id, "path": row.path, "anchor": row.anchor, "anchorState": state,
                "body": row.body, "status": row.status, "authorId": row.created_by,
                "authorName": row.author_name, "createdAt": iso(row.created_at),
                "resolvedAt": row.resolved_at.map(iso), "resolvedBy": row.resolved_by,
            })
        })
        .collect())
}

async fn all(call: &Call, design: Uuid, only: Option<Uuid>) -> Result<Vec<Value>, Stop> {
    let (store, org) = (call.store(), &call.access.org_id);
    Ok(read(&call.state, &store, org, design, only).await?)
}

pub(super) async fn list(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::View).await?;
    let comments = all(call, design.id, None).await?;
    ok(json!({ "comments": comments }))
}

/// Twenty a minute of one person and sixty of one design, counted whether or not they are then made.
fn assert_rate(call: &Call, design: Uuid) -> Result<(), Stop> {
    let Ok(mut rates) = call.rates.lock() else {
        return Ok(());
    };
    let now = Instant::now();
    for (key, max) in [
        ((false, call.access.user_id.clone()), PER_USER_PER_MINUTE),
        ((true, design.to_string()), PER_DESIGN_PER_MINUTE),
    ] {
        if !rates.count(key.clone(), now, max, MINUTE) {
            return Err(Stop::Slow(rates.seconds_left(&key, now, MINUTE)));
        }
    }
    Ok(())
}

pub(super) async fn create(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::Comment).await?;
    let body = call.body()?;
    let asked = requests::comment(&body).ok_or_else(|| ApiError::validation("invalid request"))?;
    assert_rate(call, design.id)?;
    let file = call.store().read_file(design.id, asked.path).await?;
    let file = file.ok_or_else(ApiError::not_found)?;
    let snapshot = Reader::new(Some(file.content))
        .snapshot(anchor_of(asked.anchor))
        .ok_or_else(|| ApiError::validation("the screen has no element with that id"))?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let made: i64 = sqlx::query_scalar("SELECT count(*) FROM design_comments WHERE design_id = $1")
        .bind(design.id)
        .fetch_one(&mut *tx)
        .await?;
    if made >= MAX_PER_DESIGN {
        let message = "this design has as many comments as it can hold";
        return Err(ApiError::conflict(message).into());
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO design_comments (org_id, design_id, path, anchor, snapshot, body, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
    )
    .bind(&call.access.org_id)
    .bind(design.id)
    .bind(asked.path)
    .bind(asked.anchor)
    .bind(sqlx::types::Json(&snapshot))
    .bind(asked.body)
    .bind(&call.access.user_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let comment = all(call, design.id, Some(id)).await?.pop();
    ok(json!({ "comment": comment }))
}

pub(super) async fn set_status(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::Comment).await?;
    let body = call.body()?;
    let status = requests::object(&body, &["status"], &[])
        .and_then(|body| body["status"].as_str())
        .filter(|status| matches!(*status, "open" | "resolved"))
        .ok_or_else(|| ApiError::validation("invalid request"))?;
    let id = call.id("comment_id")?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let updated = sqlx::query(
        "UPDATE design_comments SET status = $3::design_comment_status, \
         resolved_by = CASE WHEN $3 = 'resolved' THEN $4 END, \
         resolved_at = CASE WHEN $3 = 'resolved' THEN now() END \
         WHERE design_id = $1 AND id = $2",
    )
    .bind(design.id)
    .bind(id)
    .bind(status)
    .bind(&call.access.user_id)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::not_found().into());
    }
    tx.commit().await?;
    let comment = all(call, design.id, Some(id)).await?.pop();
    ok(json!({ "comment": comment }))
}
