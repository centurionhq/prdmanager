//! `organization-invitations.ts` and `invitation-accept.ts`.

use std::sync::Arc;

use axum::{
    extract::{Path, State},
    http::{header, HeaderMap},
    response::{IntoResponse, Response},
    Extension, Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    input::{invalid, length, string, Payload},
    Caller, Context,
};
use crate::{
    auth::{self, mail, Attempt, OrgAccess, OrgRole, Session, SessionAuth},
    error::ApiError,
    permissions::ProjectRole,
    state::AppState,
};

const TTL_DAYS: i64 = 7;
/// Only a minimum, as the schema of the route.
const MIN_PASSWORD: usize = 12;
const CANNOT_CREATE: &str =
    "unable to create invitation (check the project grants belong to this organization)";

/// `z.email()` and the three roles.
pub(super) struct New<'a> {
    pub(super) org_id: &'a str,
    pub(super) org_name: &'a str,
    pub(super) email: &'a str,
    pub(super) role: &'a str,
    pub(super) inviter_id: &'a str,
    pub(super) grants: &'a [(Uuid, &'static str)],
}

/// The secret of a link and what is stored of it.
fn new_secret() -> (String, String) {
    let secret = URL_SAFE_NO_PAD.encode(auth::random_bytes::<32>());
    let hash = hash_of(&secret);
    (secret, hash)
}

fn hash_of(secret: &str) -> String {
    auth::hex(&Sha256::digest(secret))
}

/// The secret goes only in the fragment, which a browser never sends to a server.
fn link(context: &Context, invitation_id: &str, secret: &str) -> String {
    format!("{}/invite/{invitation_id}#s={secret}", context.public_url)
}

/// The rows in one transaction, and then the mail. Returns the id of the invitation.
pub(super) async fn send(
    state: &AppState,
    context: &Context,
    new: &New<'_>,
) -> Result<String, ApiError> {
    let id = Uuid::new_v4().to_string();
    let expires_at = Utc::now() + Duration::days(TTL_DAYS);
    let (secret, hash) = new_secret();
    let mut tx = state.tenant(new.org_id).await?;
    sqlx::query(
        r#"INSERT INTO "invitation" ("id","organizationId","email","role","status","expiresAt",
             "createdAt","inviterId") VALUES ($1,$2,$3,$4,'pending',$5,now(),$6)"#,
    )
    .bind(&id)
    .bind(new.org_id)
    .bind(new.email)
    .bind(new.role)
    .bind(expires_at)
    .bind(new.inviter_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO invitation_secrets (invitation_id, org_id, secret_hash, expires_at)
         VALUES ($1,$2,$3,$4)",
    )
    .bind(&id)
    .bind(new.org_id)
    .bind(hash)
    .bind(expires_at)
    .execute(&mut *tx)
    .await?;
    for (project_id, role) in new.grants {
        sqlx::query(
            "INSERT INTO project_invitation_grants (invitation_id, org_id, project_id, role)
             VALUES ($1,$2,$3,$4::project_role)",
        )
        .bind(&id)
        .bind(new.org_id)
        .bind(project_id)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    let message = mail::invitation(new.email, new.org_name, &link(context, &id, &secret));
    context
        .mailer
        .send(&message)
        .await
        .map_err(ApiError::internal)?;
    Ok(id)
}

/// `projectGrants`: `None` is a grant the database would refuse.
fn grants(value: Option<&Value>) -> Result<Vec<Option<(Uuid, &'static str)>>, ApiError> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    value
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .map(|grant| {
            let grant = grant.as_object().ok_or_else(invalid)?;
            let project = string(grant, "projectId")?;
            let role = ProjectRole::parse(string(grant, "role")?).ok_or_else(invalid)?;
            Ok(Uuid::parse_str(project).ok().map(|id| (id, role.as_str())))
        })
        .collect()
}

pub(super) fn require_admin(org: &OrgAccess) -> Result<(), ApiError> {
    if org.role.is_admin() {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

/// The 429 of an attempt over its limit.
pub(super) fn limited(seconds: u64) -> Response {
    let retry = [(header::RETRY_AFTER, seconds.to_string())];
    (retry, ApiError::rate_limited()).into_response()
}

pub(super) async fn create(
    State(state): State<AppState>,
    Extension(context): Extension<Arc<Context>>,
    org: OrgAccess,
    caller: Caller,
    payload: Payload,
) -> Result<Response, ApiError> {
    require_admin(&org)?;
    let attempt = Attempt::InvitationSend {
        org_id: &org.org_id,
    };
    if let Err(seconds) = context.limits.check(attempt, caller.address) {
        return Ok(limited(seconds));
    }
    let body = payload.object()?;
    let email = string(body, "email")?;
    let role = string(body, "role")?;
    if !auth::is_email(email) || !matches!(role, "owner" | "admin" | "member") {
        return Err(invalid());
    }
    let grants = grants(body.get("projectGrants"))?;
    if org.role == OrgRole::Admin && role == "owner" {
        return Err(ApiError::forbidden_because(
            "an admin cannot invite a new owner",
        ));
    }
    let grants: Option<Vec<_>> = grants.into_iter().collect();
    let Some(grants) = grants else {
        return Err(ApiError::validation(CANNOT_CREATE));
    };
    let new = New {
        org_id: &org.org_id,
        org_name: &org.org_name,
        email,
        role,
        inviter_id: &org.session.user_id,
        grants: &grants,
    };
    // Node answers every failure here, the mail included, with this 400.
    let id = send(&state, &context, &new)
        .await
        .map_err(|_| ApiError::validation(CANNOT_CREATE))?;
    let mut tx = state.tenant(&org.org_id).await?;
    caller
        .audit(
            &mut tx,
            &org.session.user_id,
            "organization.invitation.created",
            &id,
            json!({ "role": role }),
        )
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "invitationId": id })).into_response())
}

/// Consumes the secret and marks the invitation, only within the organization.
pub(super) async fn cancel(
    conn: &mut PgConnection,
    org_id: &str,
    invitation_id: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE invitation_secrets SET consumed_at = now()
         WHERE invitation_id = $1 AND consumed_at IS NULL",
    )
    .bind(invitation_id)
    .execute(&mut *conn)
    .await?;
    // `invitation` has no row level security: the organization is filtered here.
    sqlx::query(
        r#"UPDATE "invitation" SET "status" = 'canceled' WHERE "id" = $1 AND "organizationId" = $2"#,
    )
    .bind(invitation_id)
    .bind(org_id)
    .execute(conn)
    .await?;
    Ok(())
}

pub(super) async fn revoke(
    State(state): State<AppState>,
    org: OrgAccess,
    Path((_, invitation_id)): Path<(String, String)>,
    caller: Caller,
) -> Result<Json<Value>, ApiError> {
    require_admin(&org)?;
    let mut tx = state.tenant(&org.org_id).await?;
    cancel(&mut tx, &org.org_id, &invitation_id).await?;
    caller
        .audit(
            &mut tx,
            &org.session.user_id,
            "organization.invitation.revoked",
            &invitation_id,
            json!({}),
        )
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "invitationId": invitation_id })))
}

/// A new secret, seven more days and the mail again.
pub(super) async fn resend(
    State(state): State<AppState>,
    Extension(context): Extension<Arc<Context>>,
    org: OrgAccess,
    Path((_, invitation_id)): Path<(String, String)>,
    caller: Caller,
) -> Result<Response, ApiError> {
    require_admin(&org)?;
    let attempt = Attempt::InvitationSend {
        org_id: &org.org_id,
    };
    if let Err(seconds) = context.limits.check(attempt, caller.address) {
        return Ok(limited(seconds));
    }
    let (email, status): (String, String) = sqlx::query_as(
        r#"SELECT "email", "status" FROM "invitation" WHERE "id" = $1 AND "organizationId" = $2"#,
    )
    .bind(&invitation_id)
    .bind(&org.org_id)
    .fetch_optional(state.pool())
    .await?
    .ok_or_else(ApiError::not_found)?;
    if status != "pending" {
        return Err(ApiError::conflict(format!(
            "invitation {invitation_id} is \"{status}\", not pending"
        )));
    }
    let expires_at = Utc::now() + Duration::days(TTL_DAYS);
    let (secret, hash) = new_secret();
    let mut tx = state.tenant(&org.org_id).await?;
    // A revoke or an accept that ran first must not have its secret brought back. The secret's row
    // is locked first, the order those take.
    sqlx::query("SELECT 1 FROM invitation_secrets WHERE invitation_id = $1 FOR UPDATE")
        .bind(&invitation_id)
        .execute(&mut *tx)
        .await?;
    let pending = sqlx::query(
        r#"UPDATE "invitation" SET "expiresAt" = $2 WHERE "id" = $1 AND "status" = 'pending'"#,
    )
    .bind(&invitation_id)
    .bind(expires_at)
    .execute(&mut *tx)
    .await?;
    if pending.rows_affected() == 0 {
        return Err(ApiError::conflict(format!(
            "invitation {invitation_id} is no longer pending"
        )));
    }
    sqlx::query(
        "UPDATE invitation_secrets SET secret_hash = $2, expires_at = $3, consumed_at = NULL
         WHERE invitation_id = $1",
    )
    .bind(&invitation_id)
    .bind(hash)
    .bind(expires_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let message = mail::invitation_reminder(
        &email,
        &org.org_name,
        &link(&context, &invitation_id, &secret),
    );
    context
        .mailer
        .send(&message)
        .await
        .map_err(ApiError::internal)?;
    let mut tx = state.tenant(&org.org_id).await?;
    caller
        .audit(
            &mut tx,
            &org.session.user_id,
            "organization.invitation.resent",
            &invitation_id,
            json!({}),
        )
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "invitationId": invitation_id })).into_response())
}

/// What the secret of a link opens.
struct Invited {
    org_id: String,
    invitation_id: String,
    email: String,
    hash: String,
}

/// Who accepts: the signed-in user, or one to be created.
enum Accepting {
    Existing(String),
    New { name: String, password_hash: String },
}

/// Public: the secret of the link, plus the session of that email or a name and a password.
pub(super) async fn accept(
    State(state): State<AppState>,
    Extension(context): Extension<Arc<Context>>,
    Path(path_id): Path<String>,
    headers: HeaderMap,
    caller: Caller,
    payload: Payload,
) -> Result<Response, ApiError> {
    let body = payload.object()?;
    let secret = string(body, "secret")?;
    let password = match body.get("password") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|password| length(password) >= MIN_PASSWORD)
                .ok_or_else(invalid)?,
        ),
    };
    let name = match body.get("name") {
        None => None,
        Some(_) => Some(string(body, "name")?),
    };
    let hash = hash_of(secret);
    let resolved: Option<(String, String, String)> =
        sqlx::query_as("SELECT org_id, invitation_id, email FROM resolve_invitation($1)")
            .bind(&hash)
            .fetch_optional(state.pool())
            .await?;
    // A wrong secret and a secret of another invitation are the same answer.
    let Some((org_id, invitation_id, email)) = resolved.filter(|row| row.1 == path_id) else {
        let attempt = Attempt::InvitationAccept { email: None };
        return match context.limits.check(attempt, caller.address) {
            Ok(()) => Err(ApiError::not_found()),
            Err(seconds) => Ok(limited(seconds)),
        };
    };
    let attempt = Attempt::InvitationAccept {
        email: Some(&email),
    };
    if let Err(seconds) = context.limits.check(attempt, caller.address) {
        return Ok(limited(seconds));
    }
    let invited = Invited {
        org_id,
        invitation_id,
        email,
        hash,
    };
    let session = SessionAuth::from_ref_state(&state)
        .optional(&headers)
        .await?;
    let accepting = if let Some(Session {
        user_id,
        email: signed_in,
        ..
    }) = session
    {
        if signed_in.to_lowercase() != invited.email.to_lowercase() {
            return Err(ApiError::forbidden_because(
                "signed-in session does not match the invited email",
            ));
        }
        Accepting::Existing(user_id)
    } else {
        let (Some(password), Some(name)) = (password, name) else {
            return Err(ApiError::validation(
                "name and password are required to accept as a new user",
            ));
        };
        // Before the transaction: a hash takes long and should hold no connection.
        Accepting::New {
            name: name.to_owned(),
            password_hash: auth::password::hash(password).await?,
        }
    };
    let user_id = accept_in_one_transaction(&state, &invited, accepting, &caller).await?;
    Ok(Json(json!({ "userId": user_id, "organizationId": invited.org_id })).into_response())
}

/// Consumes the secret, and with it creates the user if there is none, the membership, the project
/// grants, the accepted mark and the audit row. All or nothing.
async fn accept_in_one_transaction(
    state: &AppState,
    invited: &Invited,
    accepting: Accepting,
    caller: &Caller,
) -> Result<String, ApiError> {
    let mut tx = state.tenant(&invited.org_id).await?;
    claim(&mut tx, invited).await?;
    let role: Option<String> = sqlx::query_scalar(
        r#"SELECT "role" FROM "invitation" WHERE "id" = $1 AND "organizationId" = $2"#,
    )
    .bind(&invited.invitation_id)
    .bind(&invited.org_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let user_id = match accepting {
        Accepting::Existing(user_id) => user_id,
        Accepting::New {
            name,
            password_hash,
        } => create_user(&mut tx, &invited.email, &name, &password_hash).await?,
    };
    let role = role.as_deref().unwrap_or("member");
    add_member_once(&mut tx, &invited.org_id, &user_id, role).await?;
    sqlx::query(
        "INSERT INTO project_members (project_id, org_id, user_id, role)
         SELECT project_id, org_id, $2, role FROM project_invitation_grants WHERE invitation_id = $1
         ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role",
    )
    .bind(&invited.invitation_id)
    .bind(&user_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(r#"UPDATE "invitation" SET "status" = 'accepted' WHERE "id" = $1"#)
        .bind(&invited.invitation_id)
        .execute(&mut *tx)
        .await?;
    caller
        .audit(
            &mut tx,
            &user_id,
            "organization.invitation.accepted",
            &invited.invitation_id,
            json!({}),
        )
        .await?;
    tx.commit().await?;
    Ok(user_id)
}

/// `member` has no unique key on (organization, user), so accepts of different invitations are
/// serialized by an advisory lock, the one Node takes, before looking for the row. An existing member
/// keeps their role.
async fn add_member_once(
    conn: &mut PgConnection,
    org_id: &str,
    user_id: &str,
    role: &str,
) -> sqlx::Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("member:{org_id}:{user_id}"))
        .execute(&mut *conn)
        .await?;
    sqlx::query(
        r#"INSERT INTO "member" ("id","organizationId","userId","role","createdAt")
           SELECT $1,$2,$3,$4,now() WHERE NOT EXISTS
             (SELECT 1 FROM "member" WHERE "organizationId" = $2 AND "userId" = $3)"#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(org_id)
    .bind(user_id)
    .bind(role)
    .execute(conn)
    .await?;
    Ok(())
}

/// Locks the secret, so that of two accepts only one finds it unused.
async fn claim(conn: &mut PgConnection, invited: &Invited) -> Result<(), ApiError> {
    let (consumed_at, expires_at): (Option<DateTime<Utc>>, DateTime<Utc>) = sqlx::query_as(
        "SELECT consumed_at, expires_at FROM invitation_secrets
         WHERE invitation_id = $1 AND secret_hash = $2 FOR UPDATE",
    )
    .bind(&invited.invitation_id)
    .bind(&invited.hash)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(ApiError::not_found)?;
    if consumed_at.is_some() {
        return Err(ApiError::conflict(
            "invitation has already been accepted or revoked",
        ));
    }
    if expires_at < Utc::now() {
        return Err(ApiError::conflict("invitation has expired"));
    }
    sqlx::query("UPDATE invitation_secrets SET consumed_at = now() WHERE invitation_id = $1")
        .bind(&invited.invitation_id)
        .execute(conn)
        .await?;
    Ok(())
}

/// The user and credential `/sign-up/email` would write, with the invited email in lower case.
async fn create_user(
    conn: &mut PgConnection,
    email: &str,
    name: &str,
    password_hash: &str,
) -> sqlx::Result<String> {
    let user_id = format!("user_{}", Uuid::new_v4());
    sqlx::query(
        r#"INSERT INTO "user" ("id","name","email","emailVerified","createdAt","updatedAt")
           VALUES ($1,$2,$3,true,now(),now())"#,
    )
    .bind(&user_id)
    .bind(name)
    .bind(email.to_lowercase())
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        r#"INSERT INTO "account" ("id","accountId","providerId","userId","password","createdAt",
             "updatedAt") VALUES ($1,$2,'credential',$2,$3,now(),now())"#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&user_id)
    .bind(password_hash)
    .execute(conn)
    .await?;
    Ok(user_id)
}
