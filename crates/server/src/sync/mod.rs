//! Code reports and drift (SDD-178): the routes of `packages/server/src/api` that CI and `prdm sync`
//! call.
//!
//! A refusal is answered here, as Node words it. Only a write that nothing but Node can apply (to a
//! document open in its editor) goes there untouched, before anything is written.

mod acknowledge;
mod baseline;
mod governance;
mod impacts;
mod import;
mod oidc;
mod prdm_yaml;
mod reports;

pub(crate) use impacts::{impacts_paths_drift, sync_impacts_paths, Expected, Synced};

use std::{
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::{
    body::{to_bytes, Body, Bytes},
    extract::Request,
    http::{header, request::Parts, HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
    Extension, Router,
};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{Map, Value};
use tower::ServiceExt;
use uuid::Uuid;

use crate::{
    auth::{BearerAuth, ProjectRole, Scope, Token, Windows},
    error::ApiError,
    permissions::{can, Action},
    state::{AppState, Settings},
    store::graph::GraphPublisher,
};

/// What the handlers need besides the state.
#[derive(Clone)]
struct Ctx {
    node: Router,
    /// Where a write publishes the graph.
    graph: Option<GraphPublisher>,
    /// Who the OIDC tokens must be for.
    audience: Arc<str>,
    jwks: Arc<oidc::Jwks>,
    trust_proxy: bool,
    /// Calls per token. Node counts apart the ones forwarded to it.
    reports: Calls,
    imports: Calls,
}

type Calls = Arc<Mutex<Windows<String>>>;

const WINDOW: Duration = Duration::from_secs(60);

/// Counts a call of `token`; over `max` a minute, the 429 with its `retry-after`.
fn limit(calls: &Calls, token: &str, max: u32) -> Result<(), Response> {
    let now = Instant::now();
    let key = token.to_owned();
    let mut calls = calls.lock().unwrap_or_else(PoisonError::into_inner);
    if calls.count(key.clone(), now, max, WINDOW) {
        return Ok(());
    }
    let mut refused = ApiError::rate_limited().into_response();
    let seconds = HeaderValue::from(calls.seconds_left(&key, now, WINDOW));
    refused.headers_mut().insert(header::RETRY_AFTER, seconds);
    Err(refused)
}

/// `node` takes what is not answered here.
pub(crate) fn router(settings: &Settings, trust_proxy: bool, node: Router) -> Router<AppState> {
    Router::new()
        .merge(acknowledge::router())
        .merge(governance::router())
        .merge(impacts::router())
        .merge(import::router())
        .merge(reports::router())
        .merge(baseline::router())
        .route_layer(Extension(Ctx {
            node,
            graph: settings.graph_publisher(),
            audience: settings.audience.as_str().into(),
            jwks: Arc::new(oidc::Jwks::new()),
            trust_proxy,
            reports: Calls::default(),
            imports: Calls::default(),
        }))
}

/// Hands the request to Node as it came.
async fn forward(ctx: &Ctx, parts: Parts, body: Bytes) -> Response {
    let request = Request::from_parts(parts, Body::from(body));
    match ctx.node.clone().oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    }
}

/// The whole body, or the 413 of the route.
async fn read(body: Body, limit: usize) -> Result<Bytes, Response> {
    to_bytes(body, limit).await.map_err(|_| {
        let message = "request body exceeds the allowed limit for this endpoint";
        ApiError::payload_too_large(message).into_response()
    })
}

/// The body as `T`, only if `T` written back is the very same JSON: nothing missing, nothing more, no
/// array in the place of an object. Whatever else Node might take or refuse is for Node to say.
fn strict<T: Serialize + DeserializeOwned>(headers: &HeaderMap, body: &[u8]) -> Option<T> {
    let kind = headers.get(header::CONTENT_TYPE)?.to_str().ok()?;
    if kind.split(';').next()?.trim() != "application/json" {
        return None;
    }
    let value: Value = serde_json::from_slice(body).ok()?;
    let parsed = T::deserialize(&value).ok()?;
    (serde_json::to_value(&parsed).ok()? == value).then_some(parsed)
}

/// What Node answers to a body its route does not take: Fastify's own failure to parse it, or else
/// the `invalid` of the route's schema.
fn refusal(headers: &HeaderMap, body: &[u8], invalid: &str) -> Response {
    let kind = headers.get(header::CONTENT_TYPE);
    let kind = kind.and_then(|kind| kind.to_str().ok()).unwrap_or_default();
    let essence = kind.split(';').next().unwrap_or_default().trim();
    let unparsed = if kind.is_empty() && body.is_empty() {
        None
    } else if essence.eq_ignore_ascii_case("application/json") {
        let json = serde_json::from_slice::<Value>(body);
        json.is_err().then_some("invalid JSON body")
    } else {
        (!essence.eq_ignore_ascii_case("text/plain")).then_some("unsupported media type")
    };
    match unparsed {
        Some(cause) => ApiError::internal(cause).into_response(),
        None => ApiError::validation(invalid.to_owned()).into_response(),
    }
}

/// The body of a `z.object`, which drops the keys it does not know.
fn object(headers: &HeaderMap, body: &[u8], invalid: &str) -> Result<Map<String, Value>, Response> {
    let kind = headers.get(header::CONTENT_TYPE);
    let kind = kind.and_then(|kind| kind.to_str().ok()).unwrap_or_default();
    let essence = kind.split(';').next().unwrap_or_default().trim();
    if essence.eq_ignore_ascii_case("application/json") {
        if let Ok(Value::Object(object)) = serde_json::from_slice(body) {
            return Ok(object);
        }
    }
    Err(refusal(headers, body, invalid))
}

/// The role the user of a personal token has in the project right now.
async fn live_role(
    state: &AppState,
    org_id: &str,
    project: Uuid,
    user_id: &str,
) -> Result<Option<ProjectRole>, ApiError> {
    let org_role: Option<String> = sqlx::query_scalar(
        r#"SELECT "role" FROM "member" WHERE "organizationId" = $1 AND "userId" = $2"#,
    )
    .bind(org_id)
    .bind(user_id)
    .fetch_optional(state.pool())
    .await?;
    match org_role.as_deref() {
        None => Ok(None),
        Some("owner" | "admin") => Ok(Some(ProjectRole::Admin)),
        Some(_) => {
            let mut tx = state.tenant(org_id).await?;
            let role: Option<String> = sqlx::query_scalar(
                "SELECT role::text FROM project_members WHERE project_id = $1 AND user_id = $2",
            )
            .bind(project)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
            Ok(role.as_deref().and_then(ProjectRole::parse))
        }
    }
}

/// The project a token may act on: the scope, then the origin, then the project of the token's
/// organization and, for a personal token, what its user may do there today. What is not there and
/// what is not allowed are the same 404.
async fn token_project(
    state: &AppState,
    auth: &BearerAuth,
    headers: &HeaderMap,
    token: &Token,
    scope: Scope,
    graph_project_id: &str,
    action: Option<Action>,
) -> Result<Uuid, Response> {
    token.require(scope).map_err(IntoResponse::into_response)?;
    if let Some(refused) = auth.refused_origin(headers) {
        return Err(refused);
    }
    let found = async {
        let row: Option<(String, Uuid)> =
            sqlx::query_as("SELECT org_id, project_id FROM resolve_graph_project($1)")
                .bind(graph_project_id)
                .fetch_optional(state.pool())
                .await?;
        let Some((org_id, project)) = row else {
            return Err(ApiError::not_found());
        };
        let listed = |ids: &Vec<String>| ids.contains(&project.to_string());
        if org_id != token.org_id || !token.project_ids.as_ref().is_none_or(listed) {
            return Err(ApiError::not_found());
        }
        if let (Some(user), Some(action)) = (&token.user_id, action) {
            let role = live_role(state, &org_id, project, user).await?;
            if !role.is_some_and(|role| can(role, action)) {
                return Err(ApiError::not_found());
            }
        }
        Ok(project)
    };
    found.await.map_err(IntoResponse::into_response)
}

/// `min` to `max` UTF-16 units, as zod counts.
fn length(text: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&text.encode_utf16().count())
}

/// `(MRD|PRD|FR|SDD|ADR|WO|ART|FB)-\d{3,9}`: the ids of `packages/contracts`.
fn is_doc_id(text: &str) -> bool {
    let kinds = ["MRD", "PRD", "FR", "SDD", "ADR", "WO", "ART", "FB"];
    text.split_once('-').is_some_and(|(kind, number)| {
        kinds.contains(&kind)
            && (3..=9).contains(&number.len())
            && number.bytes().all(|b| b.is_ascii_digit())
    })
}
