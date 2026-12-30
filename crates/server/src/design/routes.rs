//! The design routes of the app served here (`PRDM_GATEWAY_DESIGN=1`, off by default). As the writes of
//! `crate::writes`, only what Rust finishes is answered: whatever it would refuse is rolled back and
//! forwarded to Node untouched, which gives its own answer. What is refused here is who may not: the
//! session, the CSRF check, the role, the design of the project and the rate of comments.

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
};

use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{ConnectInfo, FromRequestParts, RawPathParams, Request, State},
    http::{header, request::Parts, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{on, MethodFilter, MethodRouter},
    Extension, Json, Router,
};
use chrono::{DateTime, Utc};
use prdm_design_html::tokens::{replace_variables, SourceFile};
use serde_json::{json, Map, Value};
use sqlx::PgConnection;
use tower::ServiceExt;
use uuid::Uuid;

use super::{
    catalog_routes, comments, connector_routes, import_routes, job_events, job_routes, pin_routes,
    requests, system_library, system_routes, Author, DesignError, DesignErrorCode, DesignStore,
    Env, NativeScreens, Origin,
};
use crate::{
    auth::{ProjectAccess, Windows},
    designs::{is_uuid, iso},
    error::ApiError,
    forwarded,
    permissions::Action,
    query::Query,
    state::AppState,
    store::audit,
};

/// Fastify's `bodyLimit`.
const BODY_LIMIT: usize = 1_048_576;

/// The comments counted in the current minute, by person and by design.
pub(super) type CommentRates = Arc<Mutex<Windows<(bool, String)>>>;

#[derive(Debug, Clone, Copy)]
pub(crate) enum Route {
    Restore,
    Edit,
    Slides,
    Tweaks,
    Undo,
    Redo,
    Lock,
    Unlock,
    Comments,
    NewComment,
    CommentStatus,
    System,
    NewSystem,
    EditSystem,
    SystemVersions,
    UndoSystem,
    ApproveSystem,
    ActivateSystem,
    Systems,
    ExportSystem,
    ImportSystem,
    SystemFromFiles,
    SystemPreview,
    Link,
    PinPreview,
    Approve,
    SendComments,
    Jobs,
    Job,
    CancelJob,
    RetryJob,
    Catalog,
    Card,
    Upload,
    Review,
    UseTemplate,
    PreviewTemplate,
    SaveTemplate,
    Connectors,
    NewConnector,
    EditConnector,
    TestConnector,
    Data,
    RefreshData,
    ImportSources,
    Import,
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
#[allow(clippy::too_many_lines)] // one entry per route
pub(crate) fn router(node: Router, env: Env) -> Router<AppState> {
    let get = |route| serve(MethodFilter::GET, route);
    let post = |route| serve(MethodFilter::POST, route);
    Router::new()
        .route(
            project!("designs/{design_id}/revisions/{number}/restore"),
            post(Route::Restore),
        )
        .route(project!("designs/{design_id}/edit"), post(Route::Edit))
        .route(project!("designs/{design_id}/slides"), post(Route::Slides))
        .route(project!("designs/{design_id}/tweaks"), post(Route::Tweaks))
        .route(project!("designs/{design_id}/undo"), post(Route::Undo))
        .route(project!("designs/{design_id}/redo"), post(Route::Redo))
        .route(
            project!("designs/{design_id}/locks"),
            post(Route::Lock).merge(serve(MethodFilter::DELETE, Route::Unlock)),
        )
        .route(
            project!("designs/{design_id}/comments"),
            get(Route::Comments).merge(post(Route::NewComment)),
        )
        .route(
            project!("designs/{design_id}/comments/send"),
            post(Route::SendComments),
        )
        .route(project!("design-jobs"), get(Route::Jobs))
        .route(project!("design-jobs/{job_id}"), get(Route::Job))
        .route(
            project!("design-jobs/{job_id}/events"),
            axum::routing::get(job_events::events),
        )
        .route(
            project!("design-jobs/{job_id}/cancel"),
            post(Route::CancelJob),
        )
        .route(
            project!("design-jobs/{job_id}/retry"),
            post(Route::RetryJob),
        )
        .route(
            project!("designs/{design_id}/comments/{comment_id}"),
            serve(MethodFilter::PATCH, Route::CommentStatus),
        )
        .route(
            project!("designs/{design_id}/document"),
            serve(MethodFilter::PUT, Route::Link),
        )
        .route(
            project!("documents/{doc_id}/design-pins"),
            get(Route::PinPreview).merge(post(Route::Approve)),
        )
        .route(
            project!("design-systems"),
            get(Route::Systems).merge(post(Route::NewSystem)),
        )
        .route(project!("design-systems/import"), post(Route::ImportSystem))
        .route(
            project!("design-systems/from-files"),
            post(Route::SystemFromFiles),
        )
        .route(
            project!("design-systems/{system_id}/export"),
            get(Route::ExportSystem),
        )
        .route(
            project!("design-systems/{system_id}/preview"),
            post(Route::SystemPreview),
        )
        .route(
            project!("design-systems/active"),
            serve(MethodFilter::PUT, Route::ActivateSystem),
        )
        .route(
            project!("design-systems/{system_id}"),
            get(Route::System).merge(serve(MethodFilter::PATCH, Route::EditSystem)),
        )
        .route(
            project!("design-systems/{system_id}/versions"),
            get(Route::SystemVersions),
        )
        .route(
            project!("design-systems/{system_id}/undo"),
            post(Route::UndoSystem),
        )
        .route(
            project!("design-systems/{system_id}/approve"),
            post(Route::ApproveSystem),
        )
        .route(project!("catalog"), get(Route::Catalog))
        .route(project!("catalog/{type}/{card_id}"), get(Route::Card))
        .route(project!("catalog/own"), post(Route::Upload))
        .route(
            project!("catalog/own/{content_id}/review"),
            post(Route::Review),
        )
        .route(
            project!("catalog/template/{template_id}/designs"),
            post(Route::UseTemplate),
        )
        .route(
            project!("catalog/template/{template_id}/preview"),
            post(Route::PreviewTemplate),
        )
        .route(
            project!("designs/{design_id}/template"),
            post(Route::SaveTemplate),
        )
        .route(
            project!("connectors"),
            get(Route::Connectors).merge(post(Route::NewConnector)),
        )
        .route(
            project!("connectors/{connector_id}"),
            serve(MethodFilter::PUT, Route::EditConnector),
        )
        .route(
            project!("connectors/{connector_id}/test"),
            post(Route::TestConnector),
        )
        .route(
            project!("designs/{design_id}/data"),
            get(Route::Data).merge(post(Route::RefreshData)),
        )
        .route(
            project!("design-import"),
            get(Route::ImportSources).merge(post(Route::Import)),
        )
        .route_layer(Extension(node))
        .route_layer(Extension(CommentRates::default()))
        .route_layer(Extension(Arc::new(env)))
}

fn serve(method: MethodFilter, route: Route) -> MethodRouter<AppState> {
    on(
        method,
        move |State(state): State<AppState>,
              Extension(node): Extension<Router>,
              Extension(rates): Extension<CommentRates>,
              Extension(env): Extension<Arc<Env>>,
              request: Request| handle(route, state, node, rates, env, request),
    )
}

/// Why a request is not answered with a success from here.
pub(super) enum Stop {
    Refuse(ApiError),
    /// Node answers it. Only before anything is committed.
    Node,
    /// Answered with a file.
    Download(Download),
    /// Too many comments: the seconds to wait.
    Slow(u64),
}

impl From<ApiError> for Stop {
    fn from(error: ApiError) -> Self {
        Self::Refuse(error)
    }
}

/// The refusals of the store as `toDesignHttpError` answers them. A failure of the database may have been a commit that happened.
impl From<DesignError> for Stop {
    fn from(error: DesignError) -> Self {
        match error {
            DesignError::Refused(code, message) => Self::Refuse(match code {
                DesignErrorCode::ElementLocked => ApiError::element_locked(message),
                DesignErrorCode::VersionConflict
                | DesignErrorCode::NothingToUndo
                | DesignErrorCode::NothingToRedo => ApiError::conflict(message),
                DesignErrorCode::NotFound
                | DesignErrorCode::FileNotFound
                | DesignErrorCode::RevisionNotFound => ApiError::not_found(),
                _ => ApiError::validation(message),
            }),
            DesignError::Database(error) => error.into(),
        }
    }
}

impl From<sqlx::Error> for Stop {
    fn from(error: sqlx::Error) -> Self {
        Self::Refuse(error.into())
    }
}

/// A file to save.
pub(super) struct Download {
    pub content_type: &'static str,
    /// Letters, digits, `-` and `.` only.
    pub file_name: String,
    pub content: Vec<u8>,
}

impl IntoResponse for Download {
    fn into_response(self) -> Response {
        let disposition = format!("attachment; filename=\"{}\"", self.file_name);
        let headers = [
            (header::CONTENT_TYPE, self.content_type.to_owned()),
            (header::CONTENT_DISPOSITION, disposition),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
        ];
        (headers, self.content).into_response()
    }
}

/// A success: `200` with a body, unless said otherwise.
pub(super) struct Answer(pub StatusCode, pub Option<Value>);

#[allow(clippy::unnecessary_wraps)] // the tail of every handler
pub(super) fn ok(body: Value) -> Result<Answer, Stop> {
    Ok(Answer(StatusCode::OK, Some(body)))
}

/// A request of someone who can see the project.
pub(super) struct Call {
    pub state: AppState,
    pub access: ProjectAccess,
    pub parts: Parts,
    body: Bytes,
    params: Vec<(String, String)>,
    pub rates: CommentRates,
    pub env: Arc<Env>,
    /// What a card of Construir showed, which an approval asked from it must still find.
    pub expected: Option<super::pins::Expected>,
}

/// A design of the project.
pub(super) struct Found {
    pub id: Uuid,
}

impl Call {
    pub fn new(
        state: AppState,
        access: ProjectAccess,
        parts: Parts,
        body: Bytes,
        params: Vec<(String, String)>,
        rates: CommentRates,
        env: Arc<Env>,
    ) -> Self {
        Self {
            state,
            access,
            parts,
            body,
            params,
            rates,
            env,
            expected: None,
        }
    }

    /// A parameter of the path.
    pub fn param(&self, name: &str) -> &str {
        let found = self.params.iter().find(|(key, _)| key == name);
        found.map_or("", |(_, value)| value)
    }

    /// The id of a parameter that is one; anything else is not found.
    pub fn id(&self, name: &str) -> Result<Uuid, Stop> {
        Some(self.param(name))
            .filter(|id| is_uuid(id))
            .and_then(|id| Uuid::parse_str(id).ok())
            .ok_or_else(|| ApiError::not_found().into())
    }

    pub fn project(&self) -> Result<Uuid, Stop> {
        Ok(Uuid::parse_str(&self.access.project_id).map_err(ApiError::internal)?)
    }

    /// One audit entry of the person who asked, in the transaction of what it records.
    pub async fn audit(
        &self,
        conn: &mut PgConnection,
        action: &str,
        target: impl ToString + Send,
        metadata: Value,
    ) -> Result<(), Stop> {
        let peer = self.parts.extensions.get::<ConnectInfo<SocketAddr>>();
        let trust = self.state.trust_proxy();
        let ip = peer.map(|peer| forwarded::client_ip(&self.parts.headers, peer.0.ip(), trust));
        let agent = self.parts.headers.get(header::USER_AGENT);
        let entry = audit::Entry {
            project_id: Some(self.project()?),
            actor_type: "user".into(),
            actor_id: self.access.user_id.clone(),
            action: action.into(),
            target: target.to_string(),
            metadata: metadata.as_object().cloned().unwrap_or_else(Map::new),
            ip: ip.map(|ip| ip.to_string()),
            user_agent: agent.and_then(|v| v.to_str().ok()).map(str::to_owned),
        };
        audit::record(conn, &entry)
            .await
            .map_err(ApiError::internal)?;
        Ok(())
    }

    pub fn require(&self, action: Action) -> Result<(), Stop> {
        Ok(self.access.require(action)?)
    }

    pub fn body_len(&self) -> usize {
        self.body.len()
    }

    /// The body as Fastify parses it: what is not JSON at all is a failure, what is text stays text.
    pub fn body(&self) -> Result<Value, Stop> {
        let unparsed = |cause: &str| Stop::Refuse(ApiError::internal(cause));
        let kind = self.parts.headers.get(header::CONTENT_TYPE);
        let kind = kind.and_then(|kind| kind.to_str().ok()).unwrap_or_default();
        let essence = kind.split(';').next().unwrap_or_default().trim();
        if kind.is_empty() && self.body.is_empty() {
            Ok(Value::Null)
        } else if essence.eq_ignore_ascii_case("application/json") {
            serde_json::from_slice(&self.body).map_err(|_| unparsed("invalid JSON body"))
        } else if essence.eq_ignore_ascii_case("text/plain") {
            Ok(Value::String(
                String::from_utf8_lossy(&self.body).into_owned(),
            ))
        } else {
            Err(unparsed("unsupported media type"))
        }
    }

    pub fn query(&self) -> Query {
        Query::parse(self.parts.uri.query().unwrap_or_default())
    }

    pub fn store(&self) -> DesignStore {
        let pool = self.state.pool().clone();
        DesignStore::new(pool, &self.access.org_id, Arc::new(NativeScreens))
    }

    /// A design of this project that the caller may do `action` on; anything else is not found.
    pub async fn design(&self, action: Action) -> Result<Found, Stop> {
        self.require(action)?;
        let id = self.id("design_id").map_err(|_| ApiError::not_found())?;
        let mut tx = self.state.tenant(&self.access.org_id).await?;
        let found: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM design_projects \
             WHERE id = $1 AND org_id = $2 AND project_id = $3::uuid)",
        )
        .bind(id)
        .bind(&self.access.org_id)
        .bind(&self.access.project_id)
        .fetch_one(&mut *tx)
        .await?;
        if !found {
            return Err(ApiError::not_found().into());
        }
        Ok(Found { id })
    }
}

#[derive(sqlx::FromRow)]
struct Revision {
    number: i32,
    origin: String,
    summary: String,
    created_by: String,
    created_at: DateTime<Utc>,
    files: sqlx::types::Json<Vec<super::FileMeta>>,
}

impl Revision {
    fn dto(&self) -> Value {
        json!({
            "number": self.number, "origin": self.origin, "summary": self.summary,
            "createdBy": self.created_by, "createdAt": iso(self.created_at), "files": self.files.0,
        })
    }
}

async fn read_revision(call: &Call, design: Uuid, number: i32) -> Result<Revision, Stop> {
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    Ok(sqlx::query_as(
        "SELECT number, origin::text AS origin, summary, created_by, created_at, files \
         FROM design_revisions WHERE design_id = $1 AND number = $2",
    )
    .bind(design)
    .bind(number)
    .fetch_one(&mut *tx)
    .await?)
}

fn invalid_request() -> ApiError {
    ApiError::validation("invalid request")
}

fn invalid_query() -> ApiError {
    ApiError::validation("invalid query")
}

async fn restore(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::RestoreVersion).await?;
    let expected = requests::step(&call.body()?).ok_or_else(invalid_request)?;
    let number = call.param("number");
    let number: i32 = number
        .bytes()
        .all(|b| b.is_ascii_digit())
        .then(|| number.parse().ok())
        .flatten()
        .filter(|number| *number > 0)
        .ok_or_else(invalid_request)?;
    let store = call.store();
    let user = &call.access.user_id;
    let made = store
        .restore_revision(design.id, number, user, Some(expected))
        .await?;
    let revision = read_revision(call, design.id, made).await?;
    ok(json!({ "revision": revision.dto() }))
}

async fn edit(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let asked = requests::edit(&call.body()?).ok_or_else(invalid_request)?;
    let author = Author::new(&call.access.user_id, Origin::Manual, &asked.summary);
    let written = call
        .store()
        .edit_screen(
            design.id,
            &asked.path,
            asked.expected_version,
            &asked.operations,
            &author,
        )
        .await?;
    ok(json!({ "file": written.file, "revision": written.revision }))
}

async fn slides(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let body = call.body()?;
    let (expected, operation, kind) = requests::slides(&body).ok_or_else(invalid_request)?;
    let summary = format!("manual edit: slide {kind}");
    let author = Author::new(&call.access.user_id, Origin::Manual, &summary);
    let (revision, slide) = call
        .store()
        .edit_slides(design.id, expected, &operation, &author)
        .await?;
    ok(json!({ "revision": revision, "slide": slide }))
}

/// The shared styles changed by a person, as one revision over the one they were looking at.
async fn tweaks(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let (expected, changes) = requests::tweaks(&call.body()?).ok_or_else(invalid_request)?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    // A generation job writes the whole design: a change made meanwhile would be lost under it.
    let generating: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_jobs WHERE design_id = $1 AND status IN ('queued', 'running'))",
    )
    .bind(design.id)
    .fetch_one(&mut *tx)
    .await?;
    if generating {
        return Err(ApiError::conflict("the design is being generated").into());
    }
    let files: Vec<(String, String)> = sqlx::query_as(
        r#"SELECT path, content FROM design_files
           WHERE design_id = $1 AND (path LIKE '%.html' OR path LIKE '%.css') ORDER BY path COLLATE "C""#,
    )
    .bind(design.id)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    let files: Vec<SourceFile> = files
        .into_iter()
        .map(|(path, content)| SourceFile { path, content })
        .collect();
    let replaced = replace_variables(&files, &changes)
        .map_err(|error| ApiError::validation(error.to_string()))?;
    if replaced.files.is_empty() {
        let mut tx = call.state.tenant(&call.access.org_id).await?;
        let revision: i32 =
            sqlx::query_scalar("SELECT revision FROM design_projects WHERE id = $1")
                .bind(design.id)
                .fetch_one(&mut *tx)
                .await?;
        return ok(json!({ "revision": revision, "screens": [], "files": [] }));
    }
    let names: Vec<&str> = changes.iter().map(|change| change.name.as_str()).collect();
    let summary = format!("manual edit: {}", names.join(", "));
    let author = Author::new(&call.access.user_id, Origin::Manual, &summary);
    let written: Vec<(&str, &str)> = replaced
        .files
        .iter()
        .map(|file| (file.path.as_str(), file.content.as_str()))
        .collect();
    // Over another revision than the one read, it is refused.
    let (revision, _) = call
        .store()
        .edit_files(design.id, expected, &written, &author)
        .await?;
    let paths: Vec<&str> = written.iter().map(|(path, _)| *path).collect();
    ok(json!({ "revision": revision, "screens": replaced.screens, "files": paths }))
}

async fn step(call: &Call, redo: bool) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let expected = requests::step(&call.body()?).ok_or_else(invalid_request)?;
    let (store, user) = (call.store(), &call.access.user_id);
    let revision = if redo {
        store.redo(design.id, user, expected).await?
    } else {
        store.undo(design.id, user, expected).await?
    };
    ok(json!({ "revision": revision }))
}

async fn lock(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let body = call.body()?;
    let (path, element) = requests::lock_target(&body).ok_or_else(invalid_request)?;
    let user = &call.access.user_id;
    call.store().lock(design.id, path, element, user).await?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let (locked_by, name, at): (String, String, DateTime<Utc>) = sqlx::query_as(
        r#"SELECT l.locked_by, u.name, l.locked_at FROM design_element_locks l
           JOIN "user" u ON u.id = l.locked_by
           WHERE l.design_id = $1 AND l.path = $2 AND l.element_id = $3"#,
    )
    .bind(design.id)
    .bind(path)
    .bind(element)
    .fetch_one(&mut *tx)
    .await?;
    ok(json!({ "lock": {
        "path": path, "elementId": element, "lockedBy": locked_by,
        "lockedByName": name, "lockedAt": iso(at),
    } }))
}

async fn unlock(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let query = call.query();
    query
        .only(&["path", "elementId"])
        .map_err(|_| invalid_query())?;
    let value = |name| {
        let found = query.string(name, 0, 200).map_err(|_| invalid_query())?;
        Ok::<Value, Stop>(found.ok_or_else(invalid_query)?.into())
    };
    let (path, element) = (value("path")?, value("elementId")?);
    let path = requests::screen(&path).ok_or_else(invalid_query)?;
    let element = requests::element_id(&element).ok_or_else(invalid_query)?;
    call.store().unlock(design.id, path, element).await?;
    Ok(Answer(StatusCode::NO_CONTENT, None))
}

async fn run(
    route: Route,
    state: AppState,
    mut parts: Parts,
    body: Bytes,
    rates: CommentRates,
    env: Arc<Env>,
) -> Result<Answer, Stop> {
    let access = ProjectAccess::from_request_parts(&mut parts, &state).await?;
    let params = RawPathParams::from_request_parts(&mut parts, &state)
        .await
        .map_err(|_| ApiError::not_found())?;
    let params = params
        .iter()
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect();
    let call = Call::new(state, access, parts, body, params, rates, env);
    dispatch(route, &call).await
}

/// A route of this module asked for by a confirmed card of Construir, with its body and parameters.
/// `None` when it would not do it: the card says so in its own words.
///
/// # Errors
/// The refusal of a route that has one, or a failure of the database.
pub(crate) async fn invoke(
    state: &AppState,
    access: &ProjectAccess,
    mut parts: Parts,
    route: Route,
    params: &[(&str, &str)],
    body: &Value,
    expected: Option<super::pins::Expected>,
) -> Result<Option<Value>, ApiError> {
    let kind = HeaderValue::from_static("application/json");
    parts.headers.insert(header::CONTENT_TYPE, kind);
    let params = params
        .iter()
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
        .collect();
    let env = Arc::new(state.settings().design_env.clone());
    let (state, access) = (state.clone(), access.clone());
    let body = Bytes::from(body.to_string());
    let rates = CommentRates::default();
    let mut call = Call::new(state, access, parts, body, params, rates, env);
    call.expected = expected;
    match dispatch(route, &call).await {
        Ok(Answer(_, answer)) => Ok(Some(answer.unwrap_or(Value::Null))),
        Err(Stop::Refuse(error)) => Err(error),
        Err(_) => Ok(None),
    }
}

async fn dispatch(route: Route, call: &Call) -> Result<Answer, Stop> {
    match route {
        Route::Restore => restore(call).await,
        Route::Edit => edit(call).await,
        Route::Slides => slides(call).await,
        Route::Tweaks => tweaks(call).await,
        Route::Undo => step(call, false).await,
        Route::Redo => step(call, true).await,
        Route::Lock => lock(call).await,
        Route::Unlock => unlock(call).await,
        Route::Comments => comments::list(call).await,
        Route::NewComment => comments::create(call).await,
        Route::CommentStatus => comments::set_status(call).await,
        Route::System => system_routes::detail(call).await,
        Route::NewSystem => system_routes::create(call).await,
        Route::EditSystem => system_routes::edit(call).await,
        Route::SystemVersions => system_routes::versions(call).await,
        Route::UndoSystem => system_routes::undo(call).await,
        Route::ApproveSystem => system_routes::approve(call).await,
        Route::ActivateSystem => system_routes::activate(call).await,
        Route::Systems => system_library::list(call).await,
        Route::ExportSystem => system_library::export(call).await,
        Route::ImportSystem => system_library::import(call).await,
        Route::SystemFromFiles => system_library::from_files(call).await,
        Route::SystemPreview => system_library::preview(call).await,
        Route::Link => pin_routes::link(call).await,
        Route::PinPreview => pin_routes::preview(call).await,
        Route::Approve => pin_routes::approve(call).await,
        Route::SendComments => job_routes::send_comments(call).await,
        Route::Jobs => job_routes::list(call).await,
        Route::Job => job_routes::detail(call).await,
        Route::CancelJob => job_routes::cancel(call).await,
        Route::RetryJob => job_routes::retry(call).await,
        Route::Catalog => catalog_routes::list(call).await,
        Route::Card => catalog_routes::detail(call).await,
        Route::Upload => catalog_routes::upload(call).await,
        Route::Review => catalog_routes::review(call).await,
        Route::UseTemplate => catalog_routes::use_template(call).await,
        Route::PreviewTemplate => catalog_routes::preview_template(call).await,
        Route::SaveTemplate => catalog_routes::save_template(call).await,
        Route::Connectors => connector_routes::list(call).await,
        Route::NewConnector => connector_routes::create(call).await,
        Route::EditConnector => connector_routes::update(call).await,
        Route::TestConnector => connector_routes::test(call).await,
        Route::Data => connector_routes::data(call, false).await,
        Route::RefreshData => connector_routes::data(call, true).await,
        Route::ImportSources => import_routes::capabilities(call).await,
        Route::Import => import_routes::import(call).await,
    }
}

async fn handle(
    route: Route,
    state: AppState,
    node: Router,
    rates: CommentRates,
    env: Arc<Env>,
    request: Request,
) -> Response {
    let (parts, body) = request.into_parts();
    // Node refuses a larger body before it looks at anything else. An archive travels as base64.
    let limit = if matches!(route, Route::ImportSystem) {
        2 * BODY_LIMIT
    } else {
        BODY_LIMIT
    };
    let Ok(body) = to_bytes(body, limit).await else {
        let message = "request body exceeds the allowed limit for this endpoint";
        return ApiError::payload_too_large(message).into_response();
    };
    let again = Request::from_parts(parts.clone(), Body::from(body.clone()));
    // In its own task: a client that goes away does not stop a write half way, as in Node.
    match tokio::spawn(run(route, state, parts, body, rates, env)).await {
        Ok(Ok(Answer(status, Some(body)))) => (status, Json(body)).into_response(),
        Ok(Ok(Answer(status, None))) => status.into_response(),
        Ok(Err(Stop::Refuse(refusal))) => refusal.into_response(),
        Ok(Err(Stop::Slow(seconds))) => {
            let mut response = ApiError::rate_limited().into_response();
            let seconds = HeaderValue::from(seconds);
            response.headers_mut().insert(header::RETRY_AFTER, seconds);
            response
        }
        Ok(Err(Stop::Download(file))) => file.into_response(),
        Ok(Err(Stop::Node)) => match node.oneshot(again).await {
            Ok(response) => response,
            Err(never) => match never {},
        },
        Err(error) => ApiError::internal(error).into_response(),
    }
}
