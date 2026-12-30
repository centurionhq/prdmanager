//! `POST .../drift/acknowledge` (`drift.ts`), with a session or with a CI token.

use std::net::SocketAddr;

use axum::{
    body::Body,
    extract::{ConnectInfo, Path, Request, State},
    http::{header, request::Parts},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{
    baseline::open_work_order, forward, is_doc_id, length, object, read, token_project, Ctx,
};
use crate::{
    auth::{BearerAuth, ProjectAccess, Scope, Token},
    engine::{self, EngineTx, Project},
    error::ApiError,
    forwarded,
    permissions::Action,
    state::AppState,
    store::{audit, StoreError},
};

/// The default body limit of Fastify.
const BODY_LIMIT: usize = 1024 * 1024;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/drift/acknowledge",
            post(by_session),
        )
        .route(
            "/api/v1/projects/{graph_project_id}/drift/acknowledge",
            post(by_token),
        )
}

struct Acknowledge {
    target: String,
    /// Only a token gives one.
    reason: Option<String>,
}

impl Acknowledge {
    fn from(body: &Map<String, Value>, kind: &str) -> Option<Self> {
        let text = |key: &str| body.get(key).and_then(Value::as_str);
        let target = text("target").filter(|target| *target == "all" || is_doc_id(target))?;
        let reason = match kind {
            "token" => Some(text("reason").filter(|reason| length(reason, 1, 500))?),
            _ => None,
        };
        Some(Self {
            target: target.to_owned(),
            reason: reason.map(str::to_owned),
        })
    }
}

/// Who acknowledges, for the audit.
struct Actor<'a> {
    org_id: &'a str,
    project: Uuid,
    kind: &'static str,
    id: &'a str,
}

async fn by_session(
    State(state): State<AppState>,
    Extension(ctx): Extension<Ctx>,
    access: ProjectAccess,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
) -> Response {
    if let Err(refused) = access.require(Action::AcknowledgeDrift) {
        return refused.into_response();
    }
    let Ok(project) = access.project_id.parse() else {
        return ApiError::internal("not a project id").into_response();
    };
    let actor = Actor {
        org_id: &access.org_id,
        project,
        kind: "user",
        id: &access.user_id,
    };
    let (parts, body) = request.into_parts();
    acknowledge(&state, &ctx, actor, peer, parts, body).await
}

async fn by_token(
    State(state): State<AppState>,
    State(auth): State<BearerAuth>,
    Extension(ctx): Extension<Ctx>,
    token: Token,
    Path(graph_project_id): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
) -> Response {
    let (parts, body) = request.into_parts();
    let project = token_project(
        &state,
        &auth,
        &parts.headers,
        &token,
        Scope::ReportsBaseline,
        &graph_project_id,
        None,
    );
    let project = match project.await {
        Ok(project) => project,
        Err(refused) => return refused,
    };
    let actor = Actor {
        org_id: &token.org_id,
        project,
        kind: "token",
        id: &token.token_id,
    };
    acknowledge(&state, &ctx, actor, peer, parts, body).await
}

async fn acknowledge(
    state: &AppState,
    ctx: &Ctx,
    actor: Actor<'_>,
    peer: SocketAddr,
    parts: Parts,
    body: Body,
) -> Response {
    let body = match read(body, BODY_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let input = match object(&parts.headers, &body, "invalid body") {
        Ok(object) => Acknowledge::from(&object, actor.kind),
        Err(refused) => return refused,
    };
    let Some(input) = input else {
        return ApiError::validation("invalid body").into_response();
    };
    let ip = forwarded::client_ip(&parts.headers, peer.ip(), ctx.trust_proxy).to_string();
    let user_agent = parts
        .headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok());
    match apply(state, ctx, &actor, &input, ip, user_agent).await {
        Ok(Some(report)) => Json(json!({ "report": report })).into_response(),
        Ok(None) => forward(ctx, parts, body).await,
        Err(error) => ApiError::internal(error).into_response(),
    }
}

/// `None`: only Node can do it.
async fn apply(
    state: &AppState,
    ctx: &Ctx,
    actor: &Actor<'_>,
    input: &Acknowledge,
    ip: String,
    user_agent: Option<&str>,
) -> Result<Option<Value>, StoreError> {
    let project = Project::load(state.pool(), actor.org_id, actor.project).await?;
    let mut tx = EngineTx::begin(state.pool(), project).await?;
    if ctx.graph.is_none() || open_work_order(tx.conn(), actor.project, state.live_docs()).await? {
        return Ok(None);
    }
    let report = engine::acknowledge(&mut tx, &input.target).await?;
    if tx.needs_node_for_live_docs(state.live_docs()).await? {
        return Ok(None);
    }
    // In the write's own transaction: a refusal of the row (a reason that looks like a secret) must undo
    // the write before the request is handed to Node.
    let mut metadata = Map::new();
    if let Some(reason) = &input.reason {
        metadata.insert("reason".to_owned(), reason.clone().into());
    }
    metadata.insert("remainingIssues".to_owned(), report.issues.len().into());
    metadata.insert(
        "hasBlockingIssues".to_owned(),
        report.has_blocking_issues.into(),
    );
    let entry = audit::Entry {
        project_id: Some(actor.project),
        actor_type: actor.kind.to_owned(),
        actor_id: actor.id.to_owned(),
        action: "drift.acknowledged".to_owned(),
        target: input.target.clone(),
        metadata,
        ip: Some(ip),
        user_agent: user_agent.map(str::to_owned),
    };
    audit::record(tx.conn(), &entry).await?;
    tx.commit(ctx.graph.as_ref()).await?;
    let report = serde_json::to_value(report)
        .map_err(|error| StoreError::Database(sqlx::Error::Encode(error.into())))?;
    Ok(Some(report))
}
