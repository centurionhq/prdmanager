//! The writes of accounts (SDD-176 phase 5): organizations, their members, invitations, access
//! requests, projects, tokens and the profile, and `GET /api/v1/me`, as the `/api/app` routes of Node answer them. Only with `PRDM_GATEWAY_AUTH=1`; without
//! it these paths are forwarded.
//!
//! A request that writes passes, in Node's order, the CSRF check and the body parser ([`gate`]) and
//! then the session.

mod access_requests;
mod input;
mod invitations;
mod organizations;
mod profile;
mod projects;
mod tokens;

use std::{net::SocketAddr, sync::Arc};

use axum::{
    extract::{ConnectInfo, FromRequestParts},
    http::{header, request::Parts},
    middleware,
    routing::{delete, get, patch, post},
    Router,
};
use serde_json::{Map, Value};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::{
    auth::{mail::Mailer, CookieMode, Cookies, RateLimits},
    error::ApiError,
    forwarded,
    state::{AppState, Settings},
    store::{audit, StoreError},
};

use input::gate;
pub(crate) use organizations::reconcile_superadmin_memberships;

/// What these routes need besides [`AppState`].
pub(crate) struct Context {
    mailer: Mailer,
    limits: RateLimits,
    cookies: Cookies,
    /// `PRDM_PUBLIC_URL` as it was written: the links of the mails start with it.
    public_url: String,
}

/// The routes, if the settings ask for them.
pub(crate) fn router(settings: &Settings, state: &AppState) -> Router<AppState> {
    let Some(auth) = &settings.auth else {
        return Router::new();
    };
    let context = Arc::new(Context {
        mailer: auth.mailer.clone(),
        limits: RateLimits::default(),
        cookies: Cookies::new(
            &settings.secret,
            CookieMode::new(settings.node_env.as_deref(), &settings.audience),
        ),
        public_url: settings.audience.clone(),
    });
    routes()
        .route_layer(middleware::from_fn_with_state(state.clone(), gate))
        .route_layer(axum::Extension(context))
}

fn routes() -> Router<AppState> {
    macro_rules! org {
        ($rest:literal) => {
            concat!("/api/app/organizations/{org_slug}/", $rest)
        };
    }
    macro_rules! project {
        ($rest:literal) => {
            concat!(
                "/api/app/organizations/{org_slug}/projects/{project_slug}",
                $rest
            )
        };
    }
    Router::new()
        .route(org!("projects"), post(projects::create))
        .route(project!("/settings"), patch(projects::update_settings))
        .route(project!("/archive"), post(projects::archive))
        .route(project!("/unarchive"), post(projects::unarchive))
        .route(project!("/members"), post(projects::add_member))
        .route(
            project!("/members/{user_id}"),
            delete(projects::remove_member).patch(projects::change_member),
        )
        .route(project!("/ci-tokens"), post(tokens::create_ci))
        .route(
            project!("/ci-tokens/{token_id}/revoke"),
            post(tokens::revoke_ci),
        )
        .route("/api/app/tokens", post(tokens::create_personal))
        .route(
            "/api/app/tokens/{token_id}/revoke",
            post(tokens::revoke_personal),
        )
        .route("/api/app/profile/handle", post(profile::set_handle))
        .route(
            "/api/app/profile/work-profile",
            post(profile::set_work_profile),
        )
        .route("/api/app/profile/locale", post(profile::set_locale))
        .route("/api/v1/me", get(tokens::me))
        .route("/api/app/admin/organizations", post(organizations::create))
        .route(
            "/api/app/organizations/active",
            post(organizations::set_active),
        )
        .route(
            org!("members/{user_id}"),
            delete(organizations::remove_member).patch(organizations::change_role),
        )
        .route(org!("invitations"), post(invitations::create))
        .route(
            org!("invitations/{invitation_id}/revoke"),
            post(invitations::revoke),
        )
        .route(
            org!("invitations/{invitation_id}/resend"),
            post(invitations::resend),
        )
        .route(
            "/api/app/invitations/{id}/accept",
            post(invitations::accept),
        )
        .route(org!("access-requests"), post(access_requests::create))
        .route(
            org!("access-requests/{request_id}/approve"),
            post(access_requests::approve),
        )
        .route(
            org!("access-requests/{request_id}/reject"),
            post(access_requests::reject),
        )
}

/// Where a request comes from: what the audit rows record and the limits count.
struct Caller {
    address: std::net::IpAddr,
    user_agent: Option<String>,
}

impl FromRequestParts<AppState> for Caller {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let ConnectInfo(peer) = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .ok_or_else(|| ApiError::internal("the server does not tell the peer's address"))?;
        Ok(Self {
            address: forwarded::client_ip(&parts.headers, peer.ip(), state.trust_proxy()),
            user_agent: parts
                .headers
                .get(header::USER_AGENT)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned),
        })
    }
}

impl Caller {
    /// One row of `audit_log`, for the organization of the transaction.
    async fn audit(
        &self,
        conn: &mut PgConnection,
        actor: &str,
        action: &str,
        target: &str,
        metadata: Value,
    ) -> Result<(), ApiError> {
        self.record(conn, None, actor, action, target, metadata)
            .await
    }

    /// The same, for something of one project.
    async fn audit_project(
        &self,
        conn: &mut PgConnection,
        project: Uuid,
        actor: &str,
        action: &str,
        target: &str,
        metadata: Value,
    ) -> Result<(), ApiError> {
        self.record(conn, Some(project), actor, action, target, metadata)
            .await
    }

    async fn record(
        &self,
        conn: &mut PgConnection,
        project_id: Option<Uuid>,
        actor: &str,
        action: &str,
        target: &str,
        metadata: Value,
    ) -> Result<(), ApiError> {
        let entry = audit::Entry {
            project_id,
            actor_type: "user".into(),
            actor_id: actor.into(),
            action: action.into(),
            target: target.into(),
            metadata: object(metadata),
            ip: Some(self.address.to_string()),
            user_agent: self.user_agent.clone(),
        };
        audit::record(conn, &entry).await.map_err(store_error)
    }

    /// One row of `platform_audit_log`, which belongs to no organization.
    async fn platform_audit(
        &self,
        pool: &PgPool,
        actor: &str,
        action: &str,
        target: &str,
        metadata: Value,
    ) -> Result<(), ApiError> {
        let entry = audit::PlatformEntry {
            actor_type: "user",
            actor_id: actor,
            action,
            target,
            metadata: object(metadata),
            ip: Some(self.address.to_string()),
            user_agent: self.user_agent.clone(),
        };
        audit::record_platform(pool, &entry)
            .await
            .map_err(store_error)
    }
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

fn store_error(error: StoreError) -> ApiError {
    ApiError::internal(error)
}

/// A unique violation is the answer `message`, anything else a 500.
fn conflict_if_taken(error: sqlx::Error, message: &'static str) -> ApiError {
    match &error {
        sqlx::Error::Database(db) if db.is_unique_violation() => ApiError::conflict(message),
        _ => error.into(),
    }
}
