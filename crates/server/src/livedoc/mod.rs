//! The routes that need the live document (WO-1364): review and archive, versions, blame, comments,
//! the close of a feature and agent proposals. With `PRDM_GATEWAY_LIVEDOC=1` they are answered here and
//! never forwarded: Rust owns the collaboration then, and `prdm-collab` is asked for what only the live
//! document knows. Without it, the default, this router is empty and Node answers them.

mod close;
mod comments;
mod proposals;
pub(crate) mod versions;

use std::{collections::HashMap, future::Future, net::SocketAddr};

use axum::{
    body::Bytes,
    extract::{ConnectInfo, DefaultBodyLimit, FromRequestParts, Path},
    http::{header, request::Parts},
    routing::{delete, get, post},
    Router,
};
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    auth::ProjectAccess,
    collab::live::LiveDocs,
    error::ApiError,
    forwarded,
    state::{AppState, Settings},
    store::{audit, documents},
};

/// Fastify's `bodyLimit`.
const BODY_LIMIT: usize = 1_048_576;

macro_rules! document {
    ($rest:literal) => {
        concat!(
            "/api/app/organizations/{org_slug}/projects/{project_slug}/documents/{doc_id}/",
            $rest
        )
    };
}

pub(crate) fn router(settings: &Settings) -> Router<AppState> {
    if !settings.live_routes {
        return Router::new();
    }
    Router::new()
        .route(document!("request-review"), post(versions::request_review))
        .route(document!("archive"), post(versions::archive))
        .route(document!("versions"), post(versions::create))
        .route(
            document!("versions/{version_no}/restore"),
            post(versions::restore),
        )
        .route(document!("blame"), get(versions::blame))
        .route(
            document!("comments"),
            get(comments::list).post(comments::create),
        )
        .route(
            document!("comments/{thread_id}/replies"),
            post(comments::reply),
        )
        .route(
            document!("comments/{thread_id}/resolve"),
            post(comments::resolve),
        )
        .route(
            document!("comments/{thread_id}/reopen"),
            post(comments::reopen),
        )
        .route(
            document!("comments/{thread_id}/messages/{comment_id}"),
            delete(comments::remove),
        )
        .route(document!("close"), post(close::close))
        .route(document!("force-close"), post(close::force_close))
        .route(
            document!("agent/proposals/{proposal_id}/accept"),
            post(proposals::accept),
        )
        .route(
            document!("agent/proposals/{proposal_id}/reject"),
            post(proposals::reject),
        )
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

type Params = Path<HashMap<String, String>>;

fn param<'a>(params: &'a HashMap<String, String>, name: &str) -> &'a str {
    params.get(name).map_or("", String::as_str)
}

/// An id of the path; anything else names nothing.
fn uuid_param(params: &HashMap<String, String>, name: &str) -> Result<Uuid, ApiError> {
    Uuid::parse_str(param(params, name)).map_err(|_| ApiError::not_found())
}

/// The body as an object.
fn object(body: &Bytes) -> Result<Map<String, Value>, ApiError> {
    serde_json::from_slice(body).map_err(|_| ApiError::validation("invalid body"))
}

/// Where a request came from, for the audit log.
pub(crate) struct Origin {
    pub(crate) ip: Option<String>,
    pub(crate) user_agent: Option<String>,
}

impl FromRequestParts<AppState> for Origin {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let peer = parts.extensions.get::<ConnectInfo<SocketAddr>>();
        Ok(Self {
            ip: peer.map(|ConnectInfo(peer)| {
                forwarded::client_ip(&parts.headers, peer.ip(), state.trust_proxy()).to_string()
            }),
            user_agent: parts
                .headers
                .get(header::USER_AGENT)
                .and_then(|agent| agent.to_str().ok().map(str::to_owned)),
        })
    }
}

/// In its own task: a client that goes away does not stop a write half way, as in Node.
pub(crate) async fn detached<T: Send + 'static>(
    write: impl Future<Output = Result<T, ApiError>> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::spawn(write).await.map_err(ApiError::internal)?
}

fn live(state: &AppState) -> Result<&LiveDocs, ApiError> {
    state
        .live_docs()
        .ok_or_else(|| ApiError::internal("no prdm-collab to ask"))
}

/// The document of the path, for a member of its project.
pub(crate) struct Doc {
    pub(crate) state: AppState,
    pub(crate) access: ProjectAccess,
    pub(crate) project: Uuid,
    pub(crate) row: documents::Document,
}

impl Doc {
    pub(crate) async fn find(
        state: AppState,
        access: ProjectAccess,
        doc_id: &str,
    ) -> Result<Self, ApiError> {
        let project = Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?;
        let mut tx = state.tenant(&access.org_id).await?;
        let row = documents::find(&mut tx, project, doc_id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        drop(tx);
        Ok(Self {
            state,
            access,
            project,
            row,
        })
    }

    /// Whether the document was ever written to. Until then it is empty, as Node reads it, and asking
    /// `prdm-collab` would seed it.
    pub(crate) async fn has_history(&self) -> Result<bool, ApiError> {
        let mut tx = self.state.tenant(&self.access.org_id).await?;
        Ok(sqlx::query_scalar(
            "SELECT working_state IS NOT NULL \
                    OR EXISTS(SELECT 1 FROM doc_updates WHERE document_id = $1) \
             FROM documents WHERE id = $1",
        )
        .bind(self.row.id)
        .fetch_one(&mut *tx)
        .await?)
    }

    pub(crate) async fn ask(&self, operation: Value) -> Result<Value, ApiError> {
        live(&self.state)?
            .operation(&self.access.org_id, self.project, self.row.id, &operation)
            .await
            .map_err(ApiError::internal)
    }

    pub(crate) async fn audit(
        &self,
        conn: &mut PgConnection,
        origin: Origin,
        action: &str,
        metadata: Value,
    ) -> Result<(), ApiError> {
        audit::record(
            conn,
            &audit::Entry {
                project_id: Some(self.project),
                actor_type: "user".to_owned(),
                actor_id: self.access.user_id.clone(),
                action: action.to_owned(),
                target: self.row.doc_id.clone(),
                metadata: match metadata {
                    Value::Object(metadata) => metadata,
                    _ => Map::new(),
                },
                ip: origin.ip,
                user_agent: origin.user_agent,
            },
        )
        .await
        .map_err(ApiError::internal)
    }
}
