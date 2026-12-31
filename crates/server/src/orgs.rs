//! Reads of organizations, projects and their settings (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].
//!
//! Each struct is the field allow-list of its Node route: a column that is not selected here cannot leak.

use std::collections::BTreeMap;

use axum::{extract::State, routing::get, Json, Router};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{json, Value};

use crate::{
    auth::{OrgAccess, ProjectAccess, Session, Superadmin},
    error::ApiError,
    permissions::Action,
    query::Query,
    state::AppState,
};

type Reply = Result<Json<Value>, ApiError>;

pub(crate) fn router() -> Router<AppState> {
    Router::new()
        .route("/api/app/organizations", get(organizations))
        .route(
            "/api/app/organizations/{org_slug}/members",
            get(organization_members),
        )
        .route("/api/app/admin/organizations", get(all_organizations))
        .route("/api/app/organizations/{org_slug}/projects", get(projects))
        .route(
            "/api/app/organizations/{org_slug}/projects/{project_slug}",
            get(project),
        )
        .route(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/members",
            get(project_members),
        )
        .route(
            "/api/app/organizations/{org_slug}/invitations",
            get(invitations),
        )
        .route(
            "/api/app/organizations/{org_slug}/access-requests",
            get(access_requests),
        )
        .route("/api/app/profile", get(profile))
        .route("/api/app/tokens", get(personal_tokens))
        .route(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/ci-tokens",
            get(ci_tokens),
        )
}

/// `Date.prototype.toISOString`, or `null`.
#[allow(clippy::ref_option)] // the signature serde asks for
fn iso_or_null<S: Serializer>(
    value: &Option<DateTime<Utc>>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    match value {
        Some(value) => {
            serializer.serialize_str(&value.to_rfc3339_opts(SecondsFormat::Millis, true))
        }
        None => serializer.serialize_none(),
    }
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
struct Membership {
    organization_id: String,
    slug: String,
    name: String,
    role: String,
}

async fn organizations(State(state): State<AppState>, session: Session) -> Reply {
    let organizations: Vec<Membership> = sqlx::query_as(
        r#"SELECT o."id" AS "organizationId", o."slug", o."name", m."role" FROM "member" m
           JOIN "organization" o ON o."id" = m."organizationId" WHERE m."userId" = $1"#,
    )
    .bind(&session.user_id)
    .fetch_all(state.pool())
    .await?;
    Ok(Json(json!({ "organizations": organizations })))
}

/// A member of an organization or of a project.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
struct Member {
    user_id: String,
    email: String,
    name: String,
    role: String,
    #[serde(serialize_with = "iso_or_null")]
    last_active_at: Option<DateTime<Utc>>,
}

async fn organization_members(State(state): State<AppState>, org: OrgAccess) -> Reply {
    let members: Vec<Member> = sqlx::query_as(
        r#"SELECT m."userId", u."email", u."name", m."role",
             (SELECT MAX(s."updatedAt") FROM "session" s WHERE s."userId" = m."userId") AS "lastActiveAt"
           FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = $1"#,
    )
    .bind(&org.org_id)
    .fetch_all(state.pool())
    .await?;
    Ok(Json(json!({ "members": members })))
}

#[derive(Serialize, sqlx::FromRow)]
struct Organization {
    id: String,
    slug: String,
    name: String,
}

async fn all_organizations(State(state): State<AppState>, _: Superadmin) -> Reply {
    let organizations: Vec<Organization> =
        sqlx::query_as(r#"SELECT "id", "slug", "name" FROM "organization" ORDER BY "name""#)
            .fetch_all(state.pool())
            .await?;
    Ok(Json(json!({ "organizations": organizations })))
}

/// `projectSettingsSchema` of `packages/contracts`: its fields and defaults, and no other field.
#[derive(Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Settings {
    folders: BTreeMap<DocKind, String>,
    ignore: Vec<String>,
    git: Git,
    triage: Triage,
    lifecycle: Lifecycle,
    pub(crate) default_branch: String,
    github_repository: Option<String>,
    pub(crate) github_repository_id: Option<u64>,
    pub(crate) github_owner_id: Option<u64>,
    pub(crate) hash_algo_version: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            folders: BTreeMap::new(),
            ignore: Vec::new(),
            git: Git::default(),
            triage: Triage::default(),
            lifecycle: Lifecycle::default(),
            default_branch: "main".into(),
            github_repository: None,
            github_repository_id: None,
            github_owner_id: None,
            hash_algo_version: 1,
        }
    }
}

#[derive(Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[allow(clippy::upper_case_acronyms)] // the names of the documents
enum DocKind {
    MRD,
    PRD,
    FR,
    SDD,
    ADR,
    WO,
    ART,
    FB,
}

#[derive(Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Git {
    max_commits: u64,
    enforce_refs: bool,
    enforce_refs_since: Option<String>,
}

impl Default for Git {
    fn default() -> Self {
        Self {
            max_commits: 500,
            enforce_refs: true,
            enforce_refs_since: None,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Triage {
    auto_link_min_score: f64,
    auto_link_margin: f64,
    max_candidates: u64,
    min_matched_terms: u64,
}

impl Default for Triage {
    fn default() -> Self {
        Self {
            auto_link_min_score: 0.5,
            auto_link_margin: 1.05,
            max_candidates: 5,
            min_matched_terms: 2,
        }
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Lifecycle {
    grandfathered: Vec<Grandfathered>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Grandfathered {
    id: String,
    hash: String,
}

#[derive(sqlx::FromRow)]
pub(crate) struct ProjectRow {
    pub(crate) id: String,
    pub(crate) slug: String,
    name: String,
    graph_project_id: String,
    settings: sqlx::types::Json<Value>,
    archived_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectSummary {
    pub(crate) id: String,
    slug: String,
    name: String,
    graph_project_id: String,
    settings: Settings,
    #[serde(serialize_with = "iso_or_null")]
    archived_at: Option<DateTime<Utc>>,
}

impl TryFrom<ProjectRow> for ProjectSummary {
    type Error = ApiError;

    fn try_from(row: ProjectRow) -> Result<Self, Self::Error> {
        let settings = match row.settings.0 {
            Value::Null => Settings::default(),
            stored => serde_json::from_value(stored).map_err(ApiError::internal)?,
        };
        Ok(Self {
            id: row.id,
            slug: row.slug,
            name: row.name,
            graph_project_id: row.graph_project_id,
            settings,
            archived_at: row.archived_at,
        })
    }
}

/// Owners and admins see every project of the organization, a member only those with a row for them.
pub(crate) async fn visible_projects(
    state: &AppState,
    org: &OrgAccess,
) -> Result<Vec<ProjectSummary>, ApiError> {
    let mut tx = state.tenant(&org.org_id).await?;
    let rows: Vec<ProjectRow> = sqlx::query_as(
        "SELECT id::text, slug, name, graph_project_id, settings, archived_at FROM projects
         WHERE org_id = $1 AND ($2 OR id IN
           (SELECT project_id FROM project_members WHERE org_id = $1 AND user_id = $3))",
    )
    .bind(&org.org_id)
    .bind(org.role.is_admin())
    .bind(&org.session.user_id)
    .fetch_all(&mut *tx)
    .await?;
    rows.into_iter().map(ProjectSummary::try_from).collect()
}

async fn projects(State(state): State<AppState>, org: OrgAccess) -> Reply {
    let projects = visible_projects(&state, &org).await?;
    Ok(Json(json!({ "projects": projects })))
}

async fn project(State(state): State<AppState>, access: ProjectAccess) -> Reply {
    let mut tx = state.tenant(&access.org_id).await?;
    let row: ProjectRow = sqlx::query_as(
        "SELECT id::text, slug, name, graph_project_id, settings, archived_at FROM projects
         WHERE org_id = $1 AND id = $2::uuid",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::not_found())?;
    Ok(Json(json!({ "project": ProjectSummary::try_from(row)? })))
}

async fn project_members(State(state): State<AppState>, access: ProjectAccess) -> Reply {
    let mut tx = state.tenant(&access.org_id).await?;
    let members: Vec<Member> = sqlx::query_as(
        r#"SELECT pm.user_id AS "userId", u."email", u."name", pm.role::text AS "role",
             (SELECT MAX(s."updatedAt") FROM "session" s WHERE s."userId" = pm.user_id) AS "lastActiveAt"
           FROM project_members pm JOIN "user" u ON u."id" = pm.user_id
           WHERE pm.org_id = $1 AND pm.project_id = $2::uuid"#,
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({ "members": members })))
}

/// Owners and admins of the organization.
fn require_org_admin(org: &OrgAccess) -> Result<(), ApiError> {
    if org.role.is_admin() {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

/// Without the secret, which lives in another table.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "camelCase")]
struct Invitation {
    id: String,
    email: String,
    role: Option<String>,
    status: String,
    #[serde(serialize_with = "iso_or_null")]
    expires_at: Option<DateTime<Utc>>,
}

async fn invitations(State(state): State<AppState>, org: OrgAccess) -> Reply {
    require_org_admin(&org)?;
    let invitations: Vec<Invitation> = sqlx::query_as(
        r#"SELECT "id", "email", "role", "status", "expiresAt" FROM "invitation"
           WHERE "organizationId" = $1"#,
    )
    .bind(&org.org_id)
    .fetch_all(state.pool())
    .await?;
    Ok(Json(json!({ "invitations": invitations })))
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct AccessRequest {
    id: String,
    email: String,
    name: Option<String>,
    message: Option<String>,
    status: String,
    #[serde(serialize_with = "iso_or_null")]
    created_at: Option<DateTime<Utc>>,
    #[serde(serialize_with = "iso_or_null")]
    resolved_at: Option<DateTime<Utc>>,
    resolved_by: Option<String>,
}

/// The pending ones, oldest first.
async fn access_requests(State(state): State<AppState>, org: OrgAccess) -> Reply {
    require_org_admin(&org)?;
    let mut tx = state.tenant(&org.org_id).await?;
    let requests: Vec<AccessRequest> = sqlx::query_as(
        "SELECT id::text, email, name, message, status::text AS status, created_at, resolved_at,
           resolved_by FROM access_request
         WHERE org_id = $1 AND status = 'pending' ORDER BY created_at, access_request.id",
    )
    .bind(&org.org_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({ "requests": requests })))
}

async fn profile(State(state): State<AppState>, session: Session) -> Reply {
    let handle: Option<String> =
        sqlx::query_scalar("SELECT handle FROM user_profile WHERE user_id = $1")
            .bind(&session.user_id)
            .fetch_optional(state.pool())
            .await?;
    let work_profile: Option<String> =
        sqlx::query_scalar("SELECT profile FROM user_work_profile WHERE user_id = $1")
            .bind(&session.user_id)
            .fetch_optional(state.pool())
            .await?;
    let locale: Option<String> =
        sqlx::query_scalar("SELECT locale FROM user_locale WHERE user_id = $1")
            .bind(&session.user_id)
            .fetch_optional(state.pool())
            .await?;
    Ok(Json(
        json!({ "handle": handle, "workProfile": work_profile, "locale": locale }),
    ))
}

/// A token as listed: never its hash, nor the organization or user it belongs to.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[sqlx(rename_all = "snake_case")]
pub(crate) struct Token {
    id: String,
    kind: String,
    name: String,
    prefix: String,
    scopes: Vec<String>,
    project_ids: Vec<String>,
    #[serde(serialize_with = "iso_or_null")]
    expires_at: Option<DateTime<Utc>>,
    #[serde(serialize_with = "iso_or_null")]
    last_used_at: Option<DateTime<Utc>>,
    #[serde(serialize_with = "iso_or_null")]
    revoked_at: Option<DateTime<Utc>>,
    #[serde(serialize_with = "iso_or_null")]
    created_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct CiToken {
    #[sqlx(flatten)]
    #[serde(flatten)]
    token: Token,
    #[sqlx(rename = "created_by_name")]
    created_by_name: Option<String>,
}

/// The caller's own tokens in the organization of `?orgSlug=`.
async fn personal_tokens(State(state): State<AppState>, session: Session, query: Query) -> Reply {
    // Given twice it is an array for Node, which no organization has as its slug.
    let slug = query
        .text("orgSlug")
        .map_err(|_| ApiError::not_found())?
        .filter(|slug| !slug.is_empty())
        .ok_or_else(|| ApiError::validation("orgSlug is required"))?;
    let org_id: String = sqlx::query_scalar(
        r#"SELECT o."id" FROM "organization" o
           JOIN "member" m ON m."organizationId" = o."id" AND m."userId" = $2
           WHERE o."slug" = $1"#,
    )
    .bind(slug)
    .bind(&session.user_id)
    .fetch_optional(state.pool())
    .await?
    .ok_or(ApiError::not_found())?;
    let mut tx = state.tenant(&org_id).await?;
    let tokens: Vec<Token> = sqlx::query_as(
        "SELECT id::text, kind::text AS kind, name, prefix, scopes,
           COALESCE(project_ids::text[], '{}') AS project_ids,
           expires_at, last_used_at, revoked_at, created_at
         FROM api_tokens WHERE org_id = $1 AND kind = 'personal' AND user_id = $2",
    )
    .bind(&org_id)
    .bind(&session.user_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({ "tokens": tokens })))
}

async fn ci_tokens(State(state): State<AppState>, access: ProjectAccess) -> Reply {
    access.require(Action::ManageCiTokens)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let tokens: Vec<CiToken> = sqlx::query_as(
        r#"SELECT t.id::text, t.kind::text AS kind, t.name, t.prefix, t.scopes,
             COALESCE(t.project_ids::text[], '{}') AS project_ids,
             t.expires_at, t.last_used_at, t.revoked_at, t.created_at, u."name" AS created_by_name
           FROM api_tokens t LEFT JOIN "user" u ON u."id" = t.created_by
           WHERE t.org_id = $1 AND t.kind = 'project_ci' AND t.project_ids @> ARRAY[$2::uuid]"#,
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({ "tokens": tokens })))
}
