//! The two buttons of a card or a board that run no turn: the link of what an import card holds (SDD-155) and
//! «Deshacer» of a copy (WO-963).

use axum::{
    extract::{Path, State},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use sha2::Sha256;

use super::{conversation, require_construir, uuid_param, Params};
use crate::{
    auth::ProjectAccess, construir::cards::CARD, error::ApiError, preview::token, state::AppState,
};

/// `IMPORT_PREVIEW_PATH_PREFIX`.
const PREFIX: &str = "/i/";
/// How the one revision of a copy says where it comes from: what makes it one.
const ORIGIN: &str = "Copiado de «";

/// The token the preview listener of Node verifies. Its key is its own.
fn signed(payload: &Value, secret: &str) -> Option<String> {
    let mac = |key: &[u8], data: &[u8]| {
        let mut mac = Hmac::<Sha256>::new_from_slice(key).ok()?;
        mac.update(data);
        Some(mac.finalize().into_bytes())
    };
    let key = mac(secret.as_bytes(), b"prdm:design-import-preview:v1")?;
    let payload = URL_SAFE_NO_PAD.encode(payload.to_string());
    let signature = URL_SAFE_NO_PAD.encode(mac(&key, payload.as_bytes())?);
    Some(format!("{payload}.{signature}"))
}

pub(super) async fn import_preview(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    let found = conversation(&state, &access, &params).await?;
    let mut tx = state.tenant(&access.org_id).await?;
    let card: Option<Value> =
        sqlx::query_scalar("SELECT card FROM agent_conversations WHERE id = $1")
            .bind(found.id)
            .fetch_one(&mut *tx)
            .await?;
    drop(tx);
    let card = card
        .as_ref()
        .and_then(&*CARD)
        .filter(|card| card["kind"] == "confirm" && card["action"] == "create_imported_design")
        .ok_or_else(ApiError::not_found)?;
    let settings = state.settings();
    let origin = settings.preview_origin.as_deref().ok_or_else(|| {
        ApiError::conflict("design previews are not configured on this server (PRDM_PREVIEW_URL)")
    })?;
    let claims = json!({
        "org": params.get("org_slug"),
        "project": params.get("project_slug"),
        "conversation": found.id,
        "card": card["id"],
        "user": access.user_id,
        "expiresAt": token::expiry(chrono::Utc::now().timestamp_millis()),
    });
    let token = signed(&claims, &settings.secret).ok_or_else(|| ApiError::internal("no key"))?;
    Ok(Json(json!({ "url": format!("{origin}{PREFIX}{token}") })))
}

/// Takes a copy off the board while it is still as it was made.
pub(super) async fn discard_copy(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    let found = conversation(&state, &access, &params).await?;
    let design = uuid_param(&params, "design_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    let summary: Option<Option<String>> = sqlx::query_scalar(
        "SELECT r.summary FROM design_projects d \
         LEFT JOIN design_revisions r ON r.design_id = d.id AND r.number = 1 \
              AND d.revision = 1 AND d.document_id IS NULL \
         WHERE d.id = $1 AND d.project_id = $2::uuid AND d.conversation_id = $3",
    )
    .bind(design)
    .bind(&access.project_id)
    .bind(found.id)
    .fetch_optional(&mut *tx)
    .await?;
    let summary = summary.ok_or_else(ApiError::not_found)?;
    if !summary.is_some_and(|summary| summary.starts_with(ORIGIN)) {
        return Err(ApiError::conflict(
            "Sólo se puede deshacer una copia que no cambió.",
        ));
    }
    sqlx::query(
        "UPDATE design_projects SET conversation_id = NULL, document_id = NULL, updated_at = now() \
         WHERE id = $1",
    )
    .bind(design)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "designId": design })))
}
