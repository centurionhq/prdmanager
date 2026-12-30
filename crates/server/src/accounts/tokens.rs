//! `tokens.ts`, `ci-tokens.ts` and `v1-me.ts`: personal and CI tokens, and who a token is.

use std::{collections::HashSet, sync::LazyLock};

use axum::{
    extract::{Path, State},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Duration, SubsecRound, Utc};
use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, Postgres, Transaction};
use uuid::Uuid;

use super::{
    input::{invalid, length, string, Payload},
    Caller,
};
use crate::{
    auth::{self, OrgRole, ProjectAccess, Session, Token, TokenKind},
    error::ApiError,
    orgs,
    permissions::{can, Action, ProjectRole},
    query::Query,
    state::AppState,
};

type Reply = Result<Json<Value>, ApiError>;

const MAX_TTL_DAYS: i64 = 90;
const SCOPES: [&str; 6] = [
    "mcp:read",
    "mcp:write",
    "governance:read",
    "reports:write",
    "reports:baseline",
    "import:write",
];
/// A plain member may only hold these scoped to projects of theirs.
const NEED_ADMIN_UNSCOPED: [&str; 2] = ["governance:read", "reports:write"];
const NOT_IN_ORG: &str = "one or more project ids do not belong to this organization";

/// `z.iso.datetime()`: seconds required, only `Z`.
static DATETIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-5][0-9](\.[0-9]+)?Z$")
        .expect("the pattern is valid")
});

/// The fields both kinds of token are created from.
struct Wanted<'a> {
    name: &'a str,
    scopes: Vec<&'a str>,
    expires_at: DateTime<Utc>,
}

fn wanted(body: &Map<String, Value>) -> Result<Wanted<'_>, ApiError> {
    let name = string(body, "name")?;
    if length(name) > 100 {
        return Err(invalid());
    }
    let scopes = strings(body.get("scopes").ok_or_else(invalid)?)?;
    if scopes.is_empty() || !scopes.iter().all(|scope| SCOPES.contains(scope)) {
        return Err(invalid());
    }
    let expires_at = string(body, "expiresAt")?;
    if !DATETIME.is_match(expires_at) {
        return Err(invalid());
    }
    let expires_at = DateTime::parse_from_rfc3339(expires_at)
        .map_err(|_| invalid())?
        .with_timezone(&Utc)
        // A JavaScript date keeps milliseconds.
        .trunc_subsecs(3);
    Ok(Wanted {
        name,
        scopes,
        expires_at,
    })
}

fn strings(value: &Value) -> Result<Vec<&str>, ApiError> {
    value
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .map(|item| item.as_str().ok_or_else(invalid))
        .collect()
}

/// The scopes its kind may hold, and a life of at most 90 days.
fn check(wanted: &Wanted<'_>, kind: TokenKind) -> Result<(), ApiError> {
    let allowed = |scope: &str| match kind {
        TokenKind::Personal => scope != "reports:baseline",
        TokenKind::ProjectCi => matches!(
            scope,
            "governance:read" | "reports:write" | "reports:baseline"
        ),
    };
    if let Some(scope) = wanted.scopes.iter().find(|scope| !allowed(scope)) {
        return Err(ApiError::validation(format!(
            "scope {scope} is not allowed for {} tokens",
            kind.as_str()
        )));
    }
    let now = Utc::now();
    if wanted.expires_at <= now || wanted.expires_at - now > Duration::days(MAX_TTL_DAYS) {
        return Err(ApiError::validation(format!(
            "expiresAt must be within {MAX_TTL_DAYS} days of now"
        )));
    }
    Ok(())
}

/// The ids, if every one is a project of the organization of the transaction.
async fn in_organization(conn: &mut PgConnection, ids: &[&str]) -> Result<Vec<Uuid>, ApiError> {
    let refused = || ApiError::validation(NOT_IN_ORG);
    let ids = ids
        .iter()
        .map(|id| Uuid::parse_str(id).map_err(|_| refused()))
        .collect::<Result<Vec<_>, _>>()?;
    let found: i64 = sqlx::query_scalar("SELECT count(*) FROM projects WHERE id = ANY($1)")
        .bind(&ids)
        .fetch_one(conn)
        .await?;
    let distinct = ids.iter().collect::<HashSet<_>>().len();
    if usize::try_from(found) == Ok(distinct) {
        Ok(ids)
    } else {
        Err(refused())
    }
}

/// The role `user_id` has in a project, by their own row.
async fn role_in(
    conn: &mut PgConnection,
    project: &str,
    user_id: &str,
) -> Result<Option<ProjectRole>, ApiError> {
    let Ok(project) = Uuid::parse_str(project) else {
        return Ok(None);
    };
    let role: Option<String> = sqlx::query_scalar(
        "SELECT role::text FROM project_members WHERE project_id = $1 AND user_id = $2",
    )
    .bind(project)
    .bind(user_id)
    .fetch_optional(conn)
    .await?;
    Ok(role.as_deref().and_then(ProjectRole::parse))
}

struct Created {
    id: String,
    /// The listed shape of the row.
    token: Value,
    /// The whole token: it is never stored and is shown only now.
    secret: String,
}

struct Owner<'a> {
    org_id: &'a str,
    kind: TokenKind,
    user_id: Option<&'a str>,
    project_ids: Option<Vec<Uuid>>,
    created_by: &'a str,
}

/// Writes the row with the hash of the secret.
async fn insert(
    tx: &mut Transaction<'static, Postgres>,
    owner: Owner<'_>,
    wanted: &Wanted<'_>,
) -> Result<Created, ApiError> {
    let start = match owner.kind {
        TokenKind::Personal => "prdm_pat_",
        TokenKind::ProjectCi => "prdm_ci_",
    };
    let random = auth::hex(&auth::random_bytes::<8>());
    let checksum = random.bytes().map(u32::from).sum::<u32>() % 100;
    let prefix = format!("{start}{random}{checksum:02}");
    let secret = URL_SAFE_NO_PAD.encode(auth::random_bytes::<32>());
    let hash = auth::hex(&Sha256::digest(&secret));
    let row: orgs::Token = sqlx::query_as(
        "INSERT INTO api_tokens (org_id, kind, user_id, project_ids, name, prefix, secret_hash,
           scopes, expires_at, created_by, created_at)
         VALUES ($1,$2::api_token_kind,$3,$4,$5,$6,$7,$8,$9,$10,now())
         RETURNING id::text, kind::text AS kind, name, prefix, scopes,
           COALESCE(project_ids::text[], '{}') AS project_ids,
           expires_at, last_used_at, revoked_at, created_at",
    )
    .bind(owner.org_id)
    .bind(owner.kind.as_str())
    .bind(owner.user_id)
    .bind(owner.project_ids)
    .bind(wanted.name)
    .bind(&prefix)
    .bind(hash)
    .bind(&wanted.scopes)
    .bind(wanted.expires_at)
    .bind(owner.created_by)
    .fetch_one(&mut **tx)
    .await?;
    let token = serde_json::to_value(row).map_err(ApiError::internal)?;
    let id = token["id"].as_str().unwrap_or_default().to_owned();
    Ok(Created {
        id,
        token,
        secret: format!("{prefix}.{secret}"),
    })
}

/// The organization of `orgSlug` of which the user is a member.
async fn member_org(
    state: &AppState,
    slug: Option<&Value>,
    user_id: &str,
) -> Result<(String, OrgRole), ApiError> {
    let slug = match slug {
        None | Some(Value::Null | Value::Bool(false)) => None,
        Some(Value::String(slug)) if slug.is_empty() => None,
        Some(Value::Number(number)) if number.as_f64() == Some(0.0) => None,
        Some(value) => Some(value),
    }
    .ok_or_else(|| ApiError::validation("orgSlug is required"))?;
    let slug = slug.as_str().ok_or_else(ApiError::not_found)?;
    let (org_id, role): (String, String) = sqlx::query_as(
        r#"SELECT o."id", m."role" FROM "organization" o
           JOIN "member" m ON m."organizationId" = o."id" AND m."userId" = $2
           WHERE o."slug" = $1"#,
    )
    .bind(slug)
    .bind(user_id)
    .fetch_optional(state.pool())
    .await?
    .ok_or_else(ApiError::not_found)?;
    let role = match role.as_str() {
        "owner" => OrgRole::Owner,
        "admin" => OrgRole::Admin,
        _ => OrgRole::Member,
    };
    Ok((org_id, role))
}

pub(super) async fn create_personal(
    State(state): State<AppState>,
    session: Session,
    caller: Caller,
    payload: Payload,
) -> Reply {
    let slug = payload.0.as_ref().and_then(|body| body.get("orgSlug"));
    let (org_id, org_role) = member_org(&state, slug, &session.user_id).await?;
    let body = payload.object()?;
    let wanted = wanted(body)?;
    let projects = body.get("projectIds").map(strings).transpose()?;
    let projects = projects.unwrap_or_default();
    let mut tx = state.tenant(&org_id).await?;
    if !org_role.is_admin() {
        if projects.is_empty()
            && wanted
                .scopes
                .iter()
                .any(|scope| NEED_ADMIN_UNSCOPED.contains(scope))
        {
            return Err(ApiError::forbidden_because(
                "an unscoped personal token with governance:read or reports:write requires an organization admin",
            ));
        }
        for project in &projects {
            if role_in(&mut tx, project, &session.user_id).await?.is_none() {
                return Err(ApiError::forbidden_because(
                    "you must be a member of every project this token is scoped to",
                ));
            }
        }
    }
    check(&wanted, TokenKind::Personal)?;
    let project_ids = if projects.is_empty() {
        None
    } else {
        Some(in_organization(&mut tx, &projects).await?)
    };
    let owner = Owner {
        org_id: &org_id,
        kind: TokenKind::Personal,
        user_id: Some(&session.user_id),
        project_ids,
        created_by: &session.user_id,
    };
    let created = insert(&mut tx, owner, &wanted).await?;
    let metadata = json!({ "name": wanted.name, "scopes": wanted.scopes });
    caller
        .audit(
            &mut tx,
            &session.user_id,
            "token.personal.created",
            &created.id,
            metadata,
        )
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({ "token": created.token, "secret": created.secret }),
    ))
}

pub(super) async fn revoke_personal(
    State(state): State<AppState>,
    session: Session,
    Path(token_id): Path<String>,
    query: Query,
    caller: Caller,
    payload: Payload,
) -> Reply {
    // Given twice it is an array for Node, which no organization has as its slug.
    let from_query = query
        .text("orgSlug")
        .map_err(|_| ApiError::not_found())?
        .map(Value::from);
    let slug = from_query.or_else(|| payload.0.as_ref()?.get("orgSlug").cloned());
    let (org_id, _) = member_org(&state, slug.as_ref(), &session.user_id).await?;
    let id = Uuid::parse_str(&token_id).map_err(|_| ApiError::not_found())?;
    let mut tx = state.tenant(&org_id).await?;
    let mine: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM api_tokens
           WHERE id = $1 AND org_id = $2 AND kind = 'personal' AND user_id = $3)",
    )
    .bind(id)
    .bind(&org_id)
    .bind(&session.user_id)
    .fetch_one(&mut *tx)
    .await?;
    if !mine {
        return Err(ApiError::not_found());
    }
    revoke(&mut tx, id).await?;
    caller
        .audit(
            &mut tx,
            &session.user_id,
            "token.personal.revoked",
            &token_id,
            json!({}),
        )
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "tokenId": token_id })))
}

/// Idempotent: a revoked token keeps its first date.
async fn revoke(conn: &mut PgConnection, token: Uuid) -> sqlx::Result<()> {
    sqlx::query("UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL")
        .bind(token)
        .execute(conn)
        .await?;
    Ok(())
}

pub(super) async fn create_ci(
    State(state): State<AppState>,
    access: ProjectAccess,
    caller: Caller,
    payload: Payload,
) -> Reply {
    access.require(Action::ManageCiTokens)?;
    let body = payload.object()?;
    let wanted = wanted(body)?;
    let extra = body.get("projectIds").map(strings).transpose()?;
    let mut projects = vec![access.project_id.as_str()];
    for id in extra.unwrap_or_default() {
        if !projects.contains(&id) {
            projects.push(id);
        }
    }
    check(&wanted, TokenKind::ProjectCi)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let project_ids = in_organization(&mut tx, &projects).await?;
    // The token acts on every project it names: each one asks what the project of the path asks.
    if !access.org_role.is_admin() {
        for project in &projects[1..] {
            let role = role_in(&mut tx, project, &access.user_id).await?;
            if !role.is_some_and(|role| can(role, Action::ManageCiTokens)) {
                return Err(ApiError::forbidden());
            }
        }
    }
    let project_id = project_ids[0];
    let owner = Owner {
        org_id: &access.org_id,
        kind: TokenKind::ProjectCi,
        user_id: None,
        project_ids: Some(project_ids),
        created_by: &access.user_id,
    };
    let mut created = insert(&mut tx, owner, &wanted).await?;
    let metadata = json!({ "name": wanted.name, "scopes": wanted.scopes, "projectIds": projects });
    caller
        .audit_project(
            &mut tx,
            project_id,
            &access.user_id,
            "token.ci.created",
            &created.id,
            metadata,
        )
        .await?;
    tx.commit().await?;
    created.token["createdByName"] = Value::Null;
    Ok(Json(
        json!({ "token": created.token, "secret": created.secret }),
    ))
}

pub(super) async fn revoke_ci(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path((_, _, token_id)): Path<(String, String, String)>,
    caller: Caller,
) -> Reply {
    access.require(Action::ManageCiTokens)?;
    let id = Uuid::parse_str(&token_id).map_err(|_| ApiError::not_found())?;
    let project = Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let of_project: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM api_tokens
           WHERE id = $1 AND org_id = $2 AND kind = 'project_ci' AND project_ids @> ARRAY[$3])",
    )
    .bind(id)
    .bind(&access.org_id)
    .bind(project)
    .fetch_one(&mut *tx)
    .await?;
    if !of_project {
        return Err(ApiError::not_found());
    }
    revoke(&mut tx, id).await?;
    caller
        .audit_project(
            &mut tx,
            project,
            &access.user_id,
            "token.ci.revoked",
            &token_id,
            json!({}),
        )
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "tokenId": token_id })))
}

/// `GET /api/v1/me`: any live token.
pub(super) async fn me(State(state): State<AppState>, token: Token) -> Reply {
    let (id, slug, name): (String, String, String) =
        sqlx::query_as(r#"SELECT "id", "slug", "name" FROM "organization" WHERE "id" = $1"#)
            .bind(&token.org_id)
            .fetch_optional(state.pool())
            .await?
            .ok_or_else(ApiError::not_found)?;
    let user: Option<(String, String)> = match &token.user_id {
        Some(user_id) => {
            sqlx::query_as("SELECT user_id, handle FROM user_profile WHERE user_id = $1")
                .bind(user_id)
                .fetch_optional(state.pool())
                .await?
        }
        None => None,
    };
    Ok(Json(json!({
        "organization": { "id": id, "slug": slug, "name": name },
        "user": user.map(|(id, handle)| json!({ "id": id, "handle": handle })),
        "tokenKind": token.kind.as_str(),
    })))
}
