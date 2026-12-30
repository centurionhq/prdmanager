//! `admin-organizations.ts` and `organizations.ts`: the organization a superadmin creates, the active
//! one of a session and the role and removal of its members.

use std::{
    collections::HashSet,
    sync::{Arc, LazyLock},
};

use axum::{
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
    Extension, Json,
};
use regex::Regex;
use serde_json::{json, Value};
use sqlx::PgConnection;

use super::{
    conflict_if_taken,
    input::{invalid, string, Payload},
    invitations, Caller, Context,
};
use crate::{
    auth::{self, Cookie, OrgAccess, OrgRole, Session, Superadmin},
    error::ApiError,
    state::AppState,
    store::{audit, set_org},
};

static SLUG: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z0-9]+(-[a-z0-9]+)*$").expect("the pattern is valid"));

const SLUG_TAKEN: &str = "an organization with that slug already exists";

/// The superadmin gets no membership: the owner is whoever accepts the invitation.
pub(super) async fn create(
    State(state): State<AppState>,
    Extension(context): Extension<Arc<Context>>,
    Superadmin(session): Superadmin,
    caller: Caller,
    payload: Payload,
) -> Result<Json<Value>, ApiError> {
    let body = payload.object()?;
    let name = string(body, "name")?;
    let slug = string(body, "slug")?;
    let owner = string(body, "ownerEmail")?;
    if !SLUG.is_match(slug) || !auth::is_email(owner) {
        return Err(invalid());
    }
    let org_id = auth::random_id();
    sqlx::query(
        r#"INSERT INTO "organization" ("id","name","slug","createdAt") VALUES ($1,$2,$3,now())"#,
    )
    .bind(&org_id)
    .bind(name)
    .bind(slug)
    .execute(state.pool())
    .await
    .map_err(|error| conflict_if_taken(error, SLUG_TAKEN))?;
    let invitation = invitations::New {
        org_id: &org_id,
        org_name: name,
        email: owner,
        role: "owner",
        inviter_id: &session.user_id,
        grants: &[],
    };
    let invitation_id = invitations::send(&state, &context, &invitation).await?;
    let metadata = json!({ "slug": slug, "ownerEmail": owner });
    caller
        .platform_audit(
            state.pool(),
            &session.user_id,
            "platform.organization.created",
            &org_id,
            metadata,
        )
        .await?;
    Ok(Json(json!({
        "organizationId": org_id,
        "slug": slug,
        "invitationId": invitation_id,
    })))
}

/// `setActiveOrganization`: writes it on the session and sends its cookie again.
pub(super) async fn set_active(
    State(state): State<AppState>,
    Extension(context): Extension<Arc<Context>>,
    session: Session,
    headers: HeaderMap,
    payload: Payload,
) -> Result<Response, ApiError> {
    let org_id = string(payload.object()?, "organizationId")?;
    let member: bool = sqlx::query_scalar(
        r#"SELECT EXISTS(SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "userId" = $2)"#,
    )
    .bind(org_id)
    .bind(&session.user_id)
    .fetch_one(state.pool())
    .await?;
    if !member {
        return Err(ApiError::not_found());
    }
    let token = context
        .cookies
        .read(&headers, Cookie::SessionToken)
        .ok_or_else(ApiError::unauthorized)?;
    sqlx::query(
        r#"UPDATE "session" SET "activeOrganizationId" = $2, "updatedAt" = now() WHERE "token" = $1"#,
    )
    .bind(&token)
    .bind(org_id)
    .execute(state.pool())
    .await?;
    // A session that ends with the browser keeps doing so.
    let browser_only = context
        .cookies
        .read(&headers, Cookie::DontRemember)
        .is_some();
    let max_age = (!browser_only).then_some(auth::sessions::SESSION_SECONDS);
    let mut lines = vec![context.cookies.set(Cookie::SessionToken, &token, max_age)];
    if browser_only {
        lines.push(context.cookies.set(Cookie::DontRemember, "true", None));
    }
    let mut response = Json(json!({ "organizationId": org_id })).into_response();
    for line in lines {
        let line = HeaderValue::from_str(&line).map_err(ApiError::internal)?;
        response.headers_mut().append(header::SET_COOKIE, line);
    }
    Ok(response)
}

fn require_admin(org: &OrgAccess) -> Result<(), ApiError> {
    if org.role.is_admin() {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

/// The role of `target`, with every membership of the organization locked so that two changes cannot
/// both find another owner; refused by the rules of SDD-006 about owners.
async fn locked_change(
    conn: &mut PgConnection,
    org: &OrgAccess,
    target: &str,
    new_role: Option<&str>,
) -> Result<(), ApiError> {
    let members: Vec<(String, String)> = sqlx::query_as(
        r#"SELECT "userId", "role" FROM "member" WHERE "organizationId" = $1 FOR UPDATE"#,
    )
    .bind(&org.org_id)
    .fetch_all(conn)
    .await?;
    // A user may hold more than one `member` row: owners are counted by user.
    let owners: HashSet<&str> = members
        .iter()
        .filter_map(|(user, role)| (role == "owner").then_some(user.as_str()))
        .collect();
    let role = members
        .iter()
        .find_map(|(user, role)| (user == target).then_some(role.as_str()))
        .ok_or_else(ApiError::not_found)?;
    let role = if owners.contains(target) {
        "owner"
    } else {
        role
    };
    let owners = owners.len();
    if org.role == OrgRole::Admin && (role == "owner" || new_role == Some("owner")) {
        return Err(ApiError::forbidden_because(
            "an admin cannot grant, remove or demote an owner",
        ));
    }
    if role == "owner" && new_role != Some("owner") && owners <= 1 {
        return Err(ApiError::forbidden_because(
            "the last owner cannot be removed or demoted",
        ));
    }
    Ok(())
}

pub(super) async fn change_role(
    State(state): State<AppState>,
    org: OrgAccess,
    Path((_, user_id)): Path<(String, String)>,
    caller: Caller,
    payload: Payload,
) -> Result<Json<Value>, ApiError> {
    require_admin(&org)?;
    let role = string(payload.object()?, "role")?;
    if !matches!(role, "owner" | "admin" | "member") {
        return Err(invalid());
    }
    let mut tx = state.tenant(&org.org_id).await?;
    locked_change(&mut tx, &org, &user_id, Some(role)).await?;
    sqlx::query(r#"UPDATE "member" SET "role" = $1 WHERE "organizationId" = $2 AND "userId" = $3"#)
        .bind(role)
        .bind(&org.org_id)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    caller
        .audit(
            &mut tx,
            &org.session.user_id,
            "organization.member.role_changed",
            &user_id,
            json!({ "role": role }),
        )
        .await?;
    // What the member has open was authorized with the old role.
    auth::sessions::announce_revoked(&mut *tx, &user_id).await?;
    tx.commit().await?;
    Ok(Json(json!({ "userId": user_id, "role": role })))
}

/// The memberships of the organization and of its projects, the personal tokens of the organization and
/// what is open, in one transaction.
pub(super) async fn remove_member(
    State(state): State<AppState>,
    org: OrgAccess,
    Path((_, user_id)): Path<(String, String)>,
    caller: Caller,
) -> Result<Json<Value>, ApiError> {
    require_admin(&org)?;
    let mut tx = state.tenant(&org.org_id).await?;
    locked_change(&mut tx, &org, &user_id, None).await?;
    sqlx::query(r#"DELETE FROM "member" WHERE "organizationId" = $1 AND "userId" = $2"#)
        .bind(&org.org_id)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM project_members WHERE org_id = $1 AND user_id = $2")
        .bind(&org.org_id)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    caller
        .audit(
            &mut tx,
            &org.session.user_id,
            "organization.member.removed",
            &user_id,
            json!({}),
        )
        .await?;
    sqlx::query(
        "UPDATE api_tokens SET revoked_at = now()
         WHERE org_id = $1 AND kind = 'personal' AND user_id = $2 AND revoked_at IS NULL",
    )
    .bind(&org.org_id)
    .bind(&user_id)
    .execute(&mut *tx)
    .await?;
    auth::sessions::announce_revoked(&mut *tx, &user_id).await?;
    tx.commit().await?;
    Ok(Json(json!({ "userId": user_id })))
}

/// `reconcileSuperadminMemberships`, at startup: a platform admin is a member of nothing. Returns how
/// many rows it removed, each one audited.
pub(crate) async fn reconcile_superadmin_memberships(
    pool: &sqlx::PgPool,
) -> Result<usize, ApiError> {
    let mut tx = pool.begin().await?;
    set_org(&mut tx, "").await?;
    let removed: Vec<(String, String, String)> = sqlx::query_as(
        r#"DELETE FROM "member" WHERE "userId" IN (SELECT "user_id" FROM "platform_admins")
           RETURNING "id", "organizationId", "userId""#,
    )
    .fetch_all(&mut *tx)
    .await?;
    for (member_id, org_id, user_id) in &removed {
        let entry = audit::PlatformEntry {
            actor_type: "system",
            actor_id: "reconcile-superadmin-memberships",
            action: "platform.superadmin_membership.reconciled",
            target: org_id,
            metadata: super::object(json!({ "removedMemberId": member_id, "userId": user_id })),
            ip: None,
            user_agent: None,
        };
        audit::record_platform(&mut *tx, &entry)
            .await
            .map_err(super::store_error)?;
        auth::sessions::announce_revoked(&mut *tx, user_id).await?;
    }
    tx.commit().await?;
    Ok(removed.len())
}
