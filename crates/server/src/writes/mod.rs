//! The routes that write (SDD-178). What Node would refuse is rolled back and refused here with its
//! status and body. Only what this setup cannot do (a live editor or the graph in Node's hands) is
//! forwarded to Node untouched, and nothing is forwarded once a commit was tried.

mod app;
mod authoring;
mod documents;
mod feedback;
mod mcp;
mod publish;
mod work_orders;

use std::net::SocketAddr;

use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{ConnectInfo, FromRequestParts, RawPathParams, Request, State},
    http::{header, request::Parts},
    response::{IntoResponse, Response},
    routing::{on, MethodFilter, MethodRouter},
    Extension, Json, Router,
};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use tower::ServiceExt;
use uuid::Uuid;

pub(crate) use feedback::triage_text;
pub(crate) use mcp::{is_tool, Outcome};
pub(crate) use work_orders::{designs_of, work_order_context};

use crate::{
    auth::ProjectAccess,
    engine::{EngineTx, Project},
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
    Publish,
    GenerateWorkOrders,
    Claim,
    Complete,
    Archive,
    Context,
    Inbox,
    Candidates,
    Triage,
    Close,
    Duplicate,
    TriageBatch,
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
pub(crate) fn router(node: Router, routes: bool) -> Router<AppState> {
    let added = if routes {
        app::router(node.clone())
    } else {
        Router::new()
    };
    Router::new()
        .merge(added)
        .route(
            project!("documents"),
            serve(MethodFilter::POST, Route::CreateDocument),
        )
        .route(
            project!("documents/{doc_id}/publish"),
            serve(MethodFilter::POST, Route::Publish),
        )
        .route(
            project!("documents/{doc_id}/generate-work-orders"),
            serve(MethodFilter::POST, Route::GenerateWorkOrders),
        )
        .route(
            project!("work-orders/{wo_id}/claim"),
            serve(MethodFilter::POST, Route::Claim),
        )
        .route(
            project!("work-orders/{wo_id}/complete"),
            serve(MethodFilter::POST, Route::Complete),
        )
        .route(
            project!("work-orders/{wo_id}/archive"),
            serve(MethodFilter::POST, Route::Archive),
        )
        .route(
            project!("work-orders/{wo_id}/context"),
            serve(MethodFilter::GET, Route::Context),
        )
        .route(project!("inbox"), serve(MethodFilter::GET, Route::Inbox))
        .route(
            project!("feedback/{doc_id}/candidates"),
            serve(MethodFilter::GET, Route::Candidates),
        )
        .route(
            project!("feedback/{doc_id}/triage"),
            serve(MethodFilter::POST, Route::Triage),
        )
        .route(
            project!("feedback/{doc_id}/close"),
            serve(MethodFilter::POST, Route::Close),
        )
        .route(
            project!("feedback/{doc_id}/duplicate"),
            serve(MethodFilter::POST, Route::Duplicate),
        )
        .route(
            project!("feedback/triage-batch"),
            serve(MethodFilter::POST, Route::TriageBatch),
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
    /// A refusal with a code of its own: 409 `{error, message}` in the app, `toolErrorResult` in the MCP.
    Code(&'static str, String),
    /// Node answers it. Only before anything is committed.
    Node,
    /// A commit was tried and failed: it may have happened, so nothing else may run it.
    Failed(ApiError),
}

impl From<ApiError> for Stop {
    fn from(error: ApiError) -> Self {
        Self::Refuse(error)
    }
}

/// What the engine refuses is a conflict with Node's message; anything else is a failure.
impl From<StoreError> for Stop {
    fn from(error: StoreError) -> Self {
        match error {
            StoreError::Refused(message) => Self::Refuse(ApiError::conflict(message)),
            error => Self::Failed(ApiError::internal(error)),
        }
    }
}

/// What a rule of the core refuses (`ConflictError` in Node).
fn conflict(message: impl Into<std::borrow::Cow<'static, str>>) -> Stop {
    Stop::Refuse(ApiError::conflict(message))
}

fn invalid(message: impl Into<std::borrow::Cow<'static, str>>) -> Stop {
    Stop::Refuse(ApiError::validation(message))
}

fn not_found() -> Stop {
    Stop::Refuse(ApiError::not_found())
}

fn code_body(code: &str, message: &str) -> Response {
    let body = serde_json::json!({ "error": code, "message": message });
    (axum::http::StatusCode::CONFLICT, Json(body)).into_response()
}

impl From<sqlx::Error> for Stop {
    fn from(error: sqlx::Error) -> Self {
        StoreError::from(error).into()
    }
}

/// A tool call of the remote MCP, which audits its writes as `mcp-remote.ts` does.
struct McpCall {
    tool: &'static str,
    token_id: String,
    /// `dev:<handle>` of the token's user.
    actor: String,
}

/// A request of a member of the project.
struct Call {
    state: AppState,
    access: ProjectAccess,
    /// `access.project_id`.
    project: Uuid,
    parts: Parts,
    body: Bytes,
    /// The parameter after the two of the project; empty in the routes without one.
    id: String,
    /// `None` on the routes of the app.
    mcp: Option<McpCall>,
}

impl Call {
    /// The same request about another document, with another body.
    fn of(&self, id: String, body: Bytes) -> Self {
        Self {
            state: self.state.clone(),
            access: self.access.clone(),
            project: self.project,
            parts: self.parts.clone(),
            body,
            id,
            mcp: None,
        }
    }

    /// Who the frontmatter says did it.
    fn actor(&self) -> String {
        match &self.mcp {
            Some(mcp) => mcp.actor.clone(),
            None => format!("dev:{}", self.access.user_id),
        }
    }

    /// The rows the MCP writes for a call: the one of every call and the tool's own, in that order.
    /// None on the routes of the app.
    fn tool_entries(&self, target: &str, metadata: Value) -> Result<Vec<audit::Entry>, StoreError> {
        let Some(mcp) = &self.mcp else {
            return Ok(Vec::new());
        };
        let call = audit::Entry {
            project_id: Some(self.project),
            actor_type: "token".to_owned(),
            actor_id: mcp.token_id.clone(),
            action: "mcp.tool_call".to_owned(),
            target: mcp.tool.to_owned(),
            metadata: Map::from_iter([("tool".to_owned(), mcp.tool.into())]),
            ..audit::Entry::default()
        };
        let own = audit::Entry {
            project_id: Some(self.project),
            actor_type: "user".to_owned(),
            actor_id: self.access.user_id.clone(),
            action: format!("mcp.{}", mcp.tool),
            target: target.to_owned(),
            metadata: object(metadata)?,
            ..audit::Entry::default()
        };
        Ok(vec![call, own])
    }

    /// Writes the rows of [`Call::tool_entries`].
    async fn audit_tool(
        &self,
        conn: &mut PgConnection,
        target: &str,
        metadata: Value,
    ) -> Result<(), StoreError> {
        for entry in self.tool_entries(target, metadata)? {
            audit::record(conn, &entry).await?;
        }
        Ok(())
    }

    /// A write of the project, under its lock.
    async fn begin(&self) -> Result<EngineTx, Stop> {
        let pool = self.state.pool();
        let project = Project::load(pool, &self.access.org_id, self.project).await?;
        Ok(EngineTx::begin(pool, project).await?)
    }

    /// Commits and publishes the graph, unless it cannot be done whole from here.
    async fn commit(&self, mut tx: EngineTx) -> Result<(), Stop> {
        let Some(graph) = self.state.graph_publisher() else {
            return Err(Stop::Node);
        };
        if tx.needs_node_for_live_docs(self.state.live_docs()).await? {
            return Err(Stop::Node);
        }
        tx.commit(Some(graph)).await.map_err(not_committed)?;
        Ok(())
    }

    /// The body as an object; `{}` when there is none. A body Fastify cannot parse is its 500.
    fn body(&self) -> Result<Map<String, Value>, Stop> {
        let unparsed = |cause: &str| Stop::Refuse(ApiError::internal(cause));
        let kind = self.parts.headers.get(header::CONTENT_TYPE);
        let kind = kind.and_then(|kind| kind.to_str().ok()).unwrap_or_default();
        let essence = kind.split(';').next().unwrap_or_default().trim();
        let value = if kind.is_empty() && self.body.is_empty() {
            return Ok(Map::new());
        } else if essence.eq_ignore_ascii_case("application/json") {
            serde_json::from_slice(&self.body).map_err(|_| unparsed("invalid JSON body"))?
        } else if essence.eq_ignore_ascii_case("text/plain") {
            Value::String(String::new())
        } else {
            return Err(unparsed("unsupported media type"));
        };
        match value {
            Value::Object(body) => Ok(body),
            Value::Null => Ok(Map::new()),
            _ => Err(invalid("invalid body")),
        }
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
        if self.mcp.is_some() {
            return self.audit_tool(conn, target, metadata).await;
        }
        let metadata = object(metadata)?;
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

fn object(metadata: Value) -> Result<Map<String, Value>, StoreError> {
    match metadata {
        Value::Object(metadata) => Ok(metadata),
        _ => Err(StoreError::Refused(
            "audit metadata must be an object".into(),
        )),
    }
}

/// A failure of the commit itself: it may or may not have happened, so it is never forwarded.
fn not_committed(error: impl std::fmt::Display) -> Stop {
    Stop::Failed(ApiError::internal(error))
}

/// A request of the app, of a member of its project.
async fn call(state: AppState, mut parts: Parts, body: Bytes) -> Result<Call, Stop> {
    let access = ProjectAccess::from_request_parts(&mut parts, &state).await?;
    let project = Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?;
    let params = RawPathParams::from_request_parts(&mut parts, &state)
        .await
        .map_err(|_| ApiError::not_found())?;
    let id = params
        .iter()
        .nth(2)
        .map_or_default(|(_, value)| value.to_owned());
    Ok(Call {
        state,
        access,
        project,
        parts,
        body,
        id,
        mcp: None,
    })
}

/// Feedback the person registers from Construir, as the app's own `submit_feedback` with `via`.
pub(crate) async fn submit_construir_feedback(
    state: AppState,
    access: ProjectAccess,
    parts: Parts,
    text: &str,
    title: Option<&str>,
) -> Result<Value, ApiError> {
    let mut body = serde_json::json!({ "text": text, "source": "construir" });
    if let Some(title) = title {
        body["title"] = title.into();
    }
    let call = Call {
        project: Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?,
        state,
        access,
        parts,
        body: Bytes::from(body.to_string()),
        id: String::new(),
        mcp: None,
    };
    let mut call = call;
    call.parts.headers.insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("application/json"),
    );
    let done = feedback::submit_via(&call, Some("construir")).await;
    done.map_err(|stop| match stop {
        Stop::Refuse(error) | Stop::Failed(error) => error,
        Stop::Code(_, message) => ApiError::conflict(message),
        Stop::Node => ApiError::internal("the feedback could not be registered"),
    })
}

/// The publication a person confirmed on a card of Construir, over the designs it listed to them.
pub(crate) async fn publish_construir(
    state: AppState,
    access: ProjectAccess,
    parts: Parts,
    doc_id: &str,
    version_id: &str,
    content_hash: &str,
    expected: &crate::design::pins::Expected,
) -> Result<Value, ApiError> {
    let call = Call {
        project: Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?,
        state,
        access,
        parts,
        body: Bytes::new(),
        id: doc_id.to_owned(),
        mcp: None,
    };
    let published =
        publish::publish_version(&call, version_id, content_hash, Some(expected), true).await;
    published.map_err(|stop| match stop {
        Stop::Refuse(error) | Stop::Failed(error) => error,
        Stop::Code(_, message) => ApiError::conflict(message),
        Stop::Node => ApiError::conflict(format!(
            "cannot publish {doc_id}: revisá lo que marca check_requirements y pedí publicar de nuevo"
        )),
    })
}

/// The draft a confirmed card of Construir asks for; answers its id.
pub(crate) async fn create_construir_draft(
    conn: &mut PgConnection,
    project: Uuid,
    user: &str,
    kind: &str,
    title: &str,
    fields: Map<String, Value>,
    appendix: Option<&str>,
) -> Result<String, ApiError> {
    let done = documents::seeded_draft(conn, project, user, kind, title, fields, appendix).await;
    done.map_err(|stop| match stop {
        Stop::Refuse(error) | Stop::Failed(error) => error,
        Stop::Code(_, message) => ApiError::conflict(message),
        Stop::Node => ApiError::internal("the draft could not be created"),
    })
}

async fn run(route: Route, state: AppState, parts: Parts, body: Bytes) -> Result<Value, Stop> {
    let call = call(state, parts, body).await?;
    match route {
        Route::CreateDocument => documents::create(&call).await,
        Route::Publish => publish::publish(&call).await,
        Route::GenerateWorkOrders => work_orders::generate_route(&call).await,
        Route::Claim => work_orders::claim(&call).await,
        Route::Complete => work_orders::complete(&call).await,
        Route::Archive => work_orders::archive(&call).await,
        Route::Context => work_orders::context(&call).await,
        Route::Inbox => feedback::inbox(&call).await,
        Route::Candidates => feedback::candidates(&call).await,
        Route::Triage => feedback::triage(&call).await,
        Route::Close => feedback::close(&call).await,
        Route::Duplicate => feedback::duplicate(&call).await,
        Route::TriageBatch => feedback::triage_batch(&call).await,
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
        Ok(Err(Stop::Refuse(refusal) | Stop::Failed(refusal))) => refusal.into_response(),
        Ok(Err(Stop::Code(code, message))) => code_body(code, &message),
        Ok(Err(Stop::Node)) => match node.oneshot(again).await {
            Ok(response) => response,
            Err(never) => match never {},
        },
        Err(error) => ApiError::internal(error).into_response(),
    }
}
