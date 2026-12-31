//! `GET /api/health`, which the deploy checks ask, and `/api/health/turns`: whether a chat turn is running,
//! for whoever is about to restart the server.

use std::sync::Arc;

use axum::{routing::get, Json, Router};
use serde_json::json;

pub(super) const PATH: &str = "/api/health";
pub(super) const TURNS_PATH: &str = "/api/health/turns";

pub(super) fn router(agent: Option<Arc<crate::agent::Settings>>) -> Router {
    Router::new()
        .route(PATH, get(|| async { Json(json!({ "status": "ok" })) }))
        .route(
            TURNS_PATH,
            get(move || async move {
                Json(json!({ "busy": agent.is_some_and(|agent| agent.busy()) }))
            }),
        )
}
