//! Reads of organizations, projects and their settings (SDD-176 phase 2). Add routes to [`router`]; see [`crate::auth`] and [`crate::state`].
//!
//! Each struct is the field allow-list of its Node route: a column that is not selected here cannot leak.

use axum::{extract::State, routing::get, Json, Router};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Serialize, Serializer};
use serde_json::{json, Value};

use crate::{
    auth::{OrgAccess, Session, Superadmin},
    error::ApiError,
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
