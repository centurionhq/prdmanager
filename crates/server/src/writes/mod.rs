//! The routes that write (SDD-178). Only what Rust finishes as Node would is answered here: whatever
//! it would refuse, or does not do, is rolled back and forwarded to Node untouched, which then gives
//! its own answer. Nothing is forwarded once a commit was tried.

mod documents;

use std::net::SocketAddr;

use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{ConnectInfo, FromRequestParts, Request, State},
    http::{header, request::Parts},
    response::{IntoResponse, Response},
    routing::{on, MethodFilter, MethodRouter},
    Extension, Json, Router,
};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use tower::ServiceExt;
use uuid::Uuid;

use crate::{
    auth::ProjectAccess,
    error::ApiError,
    forwarded,
    permissions::Action,
    state::AppState,
    store::{audit, StoreError},
};

/// Fastify's `bodyLimit`.
const BODY_LIMIT: usize = 1_048_576;

#[derive(Debug, Clone, Copy)]
enum Route {
    CreateDocument,
}

macro_rules! project {
    ($rest:literal) => {
        concat!(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/",
            $rest
        )
    };
}

/// `node` is the proxy, for what is not finished here.
pub(crate) fn router(node: Router) -> Router<AppState> {
    Router::new()
        .route(
            project!("documents"),
            serve(MethodFilter::POST, Route::CreateDocument),
        )
        .route_layer(Extension(node))
}

fn serve(method: MethodFilter, route: Route) -> MethodRouter<AppState> {
    on(
        method,
        move |State(state): State<AppState>,
              Extension(node): Extension<Router>,
              request: Request| handle(route, state, node, request),
    )
}

/// Why a request is not answered with a success from here.
enum Stop {
    Refuse(ApiError),
    /// Node answers it. Only before anything is committed.
    Node,
}

impl From<ApiError> for Stop {
    fn from(error: ApiError) -> Self {
        Self::Refuse(error)
    }
}

impl From<StoreError> for Stop {
    fn from(error: StoreError) -> Self {
        tracing::debug!(%error, "write left to Node");
        Self::Node
    }
}

impl From<sqlx::Error> for Stop {
    fn from(error: sqlx::Error) -> Self {
        StoreError::from(error).into()
    }
}

/// A request of a member of the project.
struct Call {
    state: AppState,
    access: ProjectAccess,
    /// `access.project_id`.
    project: Uuid,
    parts: Parts,
    body: Bytes,
}

impl Call {
    /// The body as an object; `{}` when there is none. Anything else is for Node to judge.
    fn body(&self) -> Result<Map<String, Value>, Stop> {
        let kind = self.parts.headers.get(header::CONTENT_TYPE);
        let Some(kind) = kind else {
            return if self.body.is_empty() {
                Ok(Map::new())
            } else {
                Err(Stop::Node)
            };
        };
        let kind = kind.to_str().map_err(|_| Stop::Node)?;
        let essence = kind.split(';').next().unwrap_or_default().trim();
        if !essence.eq_ignore_ascii_case("application/json") {
            return Err(Stop::Node);
        }
        serde_json::from_slice(&self.body).map_err(|_| Stop::Node)
    }

    fn require(&self, action: Action) -> Result<(), Stop> {
        Ok(self.access.require(action)?)
    }

    /// The audit row of the write, in its own transaction.
    async fn audit(
        &self,
        conn: &mut PgConnection,
        action: &str,
        target: &str,
        metadata: Value,
    ) -> Result<(), StoreError> {
        let Value::Object(metadata) = metadata else {
            return Err(StoreError::Refused(
                "audit metadata must be an object".into(),
            ));
        };
        let peer = self.parts.extensions.get::<ConnectInfo<SocketAddr>>();
        let ip = peer.map(|ConnectInfo(peer)| {
            forwarded::client_ip(&self.parts.headers, peer.ip(), self.state.trust_proxy())
                .to_string()
        });
        let agent = self.parts.headers.get(header::USER_AGENT);
        audit::record(
            conn,
            &audit::Entry {
                project_id: Some(self.project),
                actor_type: "user".to_owned(),
                actor_id: self.access.user_id.clone(),
                action: action.to_owned(),
                target: target.to_owned(),
                metadata,
                ip,
                user_agent: agent.and_then(|agent| agent.to_str().ok().map(str::to_owned)),
            },
        )
        .await
    }
}

/// A failure of the commit itself: it may or may not have happened, so it is never forwarded.
fn not_committed(error: impl std::fmt::Display) -> Stop {
    Stop::Refuse(ApiError::internal(error))
}

async fn run(route: Route, state: AppState, mut parts: Parts, body: Bytes) -> Result<Value, Stop> {
    let access = ProjectAccess::from_request_parts(&mut parts, &state).await?;
    let project = Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?;
    let call = Call {
        state,
        access,
        project,
        parts,
        body,
    };
    match route {
        Route::CreateDocument => documents::create(&call).await,
    }
}

async fn handle(route: Route, state: AppState, node: Router, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    // Node refuses a larger body before it looks at anything else.
    let Ok(body) = to_bytes(body, BODY_LIMIT).await else {
        let message = "request body exceeds the allowed limit for this endpoint";
        return ApiError::payload_too_large(message).into_response();
    };
    let again = Request::from_parts(parts.clone(), Body::from(body.clone()));
    // In its own task: a client that goes away does not stop a write half way, as in Node.
    match tokio::spawn(run(route, state, parts, body)).await {
        Ok(Ok(answer)) => Json(answer).into_response(),
        Ok(Err(Stop::Refuse(refusal))) => refusal.into_response(),
        Ok(Err(Stop::Node)) => match node.oneshot(again).await {
            Ok(response) => response,
            Err(never) => match never {},
        },
        Err(error) => ApiError::internal(error).into_response(),
    }
}
