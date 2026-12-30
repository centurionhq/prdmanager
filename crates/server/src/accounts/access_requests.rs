//! The access requests of `organization-invitations.ts`: a public request and its approval or
//! rejection by an owner or admin.

use std::sync::Arc;

use axum::{
    extract::{Path, State},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde_json::{json, Value};
use sqlx::PgConnection;

use super::{
    input::{invalid, optional, trim, Payload},
    invitations::{self, limited, require_admin},
    Caller, Context,
};
use crate::{
    auth::{self, Attempt, OrgAccess},
    error::ApiError,
    state::AppState,
};

const NAME_MAX: usize = 120;
const MESSAGE_MAX: usize = 2000;
const REASON_MAX: usize = 500;

/// Public, and the same answer whether the organization exists or not.
pub(super) async fn create(
    State(state): State<AppState>,
    Extension(context): Extension<Arc<Context>>,
    Path(org_slug): Path<String>,
    caller: Caller,
    payload: Payload,
) -> Result<Response, ApiError> {
    if let Err(seconds) = context.limits.check(Attempt::AccessRequest, caller.address) {
        return Ok(limited(seconds));
    }
    let body = payload.object()?;
    let email = body
        .get("email")
        .and_then(Value::as_str)
        .map(|email| trim(email).to_lowercase())
        .filter(|email| auth::is_email(email))
        .ok_or_else(invalid)?;
    let name = optional(body, "name", trim, 1, NAME_MAX)?;
    let message = optional(body, "message", trim, 1, MESSAGE_MAX)?;
    let org_id: Option<String> =
        sqlx::query_scalar(r#"SELECT "id" FROM "organization" WHERE "slug" = $1"#)
            .bind(&org_slug)
            .fetch_optional(state.pool())
            .await?;
    if let Some(org_id) = org_id {
        let mut tx = state.tenant(&org_id).await?;
        sqlx::query(
            "INSERT INTO access_request (org_id, email, name, message) VALUES ($1,$2,$3,$4)",
        )
        .bind(&org_id)
        .bind(email)
        .bind(name)
        .bind(message)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
    }
    Ok(Json(json!({ "ok": true })).into_response())
}

/// The email of a pending request of the organization.
async fn pending(state: &AppState, org: &OrgAccess, id: &str) -> Result<String, ApiError> {
    let mut tx = state.tenant(&org.org_id).await?;
    // Compared as text, as Node compares the ids of its list.
    sqlx::query_scalar(
        "SELECT email FROM access_request
         WHERE org_id = $1 AND id::text = $2 AND status = 'pending'",
    )
    .bind(&org.org_id)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)
}

/// Resolves it if it is still pending; of two resolutions at once, one gets the 409.
async fn resolve(
    conn: &mut PgConnection,
    id: &str,
    status: &str,
    by: &str,
) -> Result<(), ApiError> {
    let current: String = sqlx::query_scalar(
        "SELECT status::text FROM access_request WHERE id::text = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if current != "pending" {
        return Err(ApiError::conflict("access request already resolved"));
    }
    sqlx::query(
        "UPDATE access_request SET status = $2::access_request_status, resolved_at = now(),
           resolved_by = $3 WHERE id::text = $1",
    )
    .bind(id)
    .bind(status)
    .bind(by)
    .execute(conn)
    .await?;
    Ok(())
}

pub(super) async fn approve(
    State(state): State<AppState>,
    Extension(context): Extension<Arc<Context>>,
    org: OrgAccess,
    Path((_, request_id)): Path<(String, String)>,
    caller: Caller,
) -> Result<Response, ApiError> {
    require_admin(&org)?;
    // The budget of the invitations: this route sends the same mail.
    let attempt = Attempt::InvitationSend {
        org_id: &org.org_id,
    };
    if let Err(seconds) = context.limits.check(attempt, caller.address) {
        return Ok(limited(seconds));
    }
    let email = pending(&state, &org, &request_id).await?;
    let member: bool = sqlx::query_scalar(
        r#"SELECT EXISTS(SELECT 1 FROM "member" m JOIN "user" u ON u."id" = m."userId"
           WHERE m."organizationId" = $1 AND lower(u."email") = lower($2))"#,
    )
    .bind(&org.org_id)
    .bind(&email)
    .fetch_one(state.pool())
    .await?;
    let mut invitation_id = None;
    if !member {
        let new = invitations::New {
            org_id: &org.org_id,
            org_name: &org.org_name,
            email: &email,
            role: "member",
            inviter_id: &org.session.user_id,
            grants: &[],
        };
        let id = invitations::send(&state, &context, &new)
            .await
            .map_err(|_| {
                ApiError::validation("unable to create invitation for this access request")
            })?;
        invitation_id = Some(id);
    }
    // The invitation first: if it fails the request stays pending and can be approved again.
    let mut tx = state.tenant(&org.org_id).await?;
    if let Err(error) = resolve(&mut tx, &request_id, "approved", &org.session.user_id).await {
        // Resolved meanwhile: no invitation is left behind.
        if let Some(id) = &invitation_id {
            invitations::cancel(&mut tx, &org.org_id, id).await?;
            tx.commit().await?;
        }
        return Err(error);
    }
    let metadata = json!({ "invitationId": invitation_id, "alreadyMember": member });
    caller
        .audit(
            &mut tx,
            &org.session.user_id,
            "organization.access_request.approved",
            &request_id,
            metadata,
        )
        .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "requestId": request_id,
        "status": "approved",
        "invitationId": invitation_id,
        "alreadyMember": member,
    }))
    .into_response())
}

pub(super) async fn reject(
    State(state): State<AppState>,
    org: OrgAccess,
    Path((_, request_id)): Path<(String, String)>,
    caller: Caller,
    payload: Payload,
) -> Result<Json<Value>, ApiError> {
    require_admin(&org)?;
    // `(req.body ?? {}).reason`: only kept in the audit row.
    let reason = match payload.0.as_ref().and_then(|body| body.get("reason")) {
        None => None,
        Some(reason) => {
            let reason = trim(reason.as_str().ok_or_else(invalid)?);
            if reason.is_empty() || super::input::length(reason) > REASON_MAX {
                return Err(invalid());
            }
            Some(reason.to_owned())
        }
    };
    pending(&state, &org, &request_id).await?;
    let mut tx = state.tenant(&org.org_id).await?;
    resolve(&mut tx, &request_id, "rejected", &org.session.user_id).await?;
    caller
        .audit(
            &mut tx,
            &org.session.user_id,
            "organization.access_request.rejected",
            &request_id,
            json!({ "reason": reason }),
        )
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "requestId": request_id, "status": "rejected" }),
    ))
}
