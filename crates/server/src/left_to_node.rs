//! With `PRDM_GATEWAY_ROUTES=1` (WO-1364): the reads of the app that were still forwarded and need
//! nothing else ported. Without the flag, the router is empty.

use axum::{
    extract::State,
    http::{header, HeaderMap},
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};

use crate::{
    auth::{self, ProjectAccess},
    error::ApiError,
    permissions::Action,
    state::{AppState, Settings},
};

/// `MEDIA_DISABLED_REASON`: there is no provider of any of them.
const NO_MEDIA: &str = "no hay un proveedor configurado para generar imágenes, audio o video";

pub(crate) fn router(settings: &Settings) -> Router<AppState> {
    if !settings.routes {
        return Router::new();
    }
    let production = settings.node_env.as_deref() == Some("production");
    Router::new()
        .route(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/media",
            get(media),
        )
        .route(
            "/api/app/csrf-token",
            get(move |headers: HeaderMap| async move { csrf(&headers, production) }),
        )
}

async fn media(State(_): State<AppState>, access: ProjectAccess) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let capabilities: Vec<Value> = ["image", "voice", "music", "video"]
        .iter()
        .map(|feature| json!({ "feature": feature, "available": false, "reason": NO_MEDIA }))
        .collect();
    Ok(Json(json!({ "capabilities": capabilities })))
}

/// Node issues it without a session: a signed-out visitor needs one to sign in.
fn csrf(headers: &HeaderMap, production: bool) -> impl IntoResponse {
    let issued = auth::issue_csrf(headers, production);
    let cookie = issued.set_cookie.map(|line| [(header::SET_COOKIE, line)]);
    (cookie, Json(json!({ "token": issued.token })))
}
