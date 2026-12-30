//! What the Node server and the gateway ask of the live documents (`collab-documents.ts`), on a
//! listener of its own: loopback only, never behind the gateway, and every request carries the shared
//! secret. The caller has already decided that the write or the revocation is allowed.

use std::sync::Arc;

use axum::{
    extract::{DefaultBodyLimit, Request, State},
    http::{header, StatusCode},
    middleware::{from_fn_with_state, Next},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::json;
use subtle::ConstantTimeEq;
use uuid::Uuid;

use super::{
    actor::{Author, Disconnect, ServerWrite, Written},
    operations::{Failure, Operation},
    permissions::DocumentName,
    room::{DocumentRooms, Unavailable},
};

/// A whole document in base64, and room to spare.
const BODY_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone)]
struct Internal {
    rooms: DocumentRooms,
    secret: Arc<str>,
}

pub fn router(rooms: DocumentRooms, secret: &str) -> Router {
    let internal = Internal {
        rooms,
        secret: secret.into(),
    };
    Router::new()
        .route("/internal/read", post(read))
        .route("/internal/write", post(write))
        .route("/internal/apply-patch", post(apply_patch))
        .route("/internal/operation", post(operation))
        .route("/internal/broadcast", post(broadcast))
        .route("/internal/close", post(close))
        .layer(DefaultBodyLimit::max(BODY_BYTES))
        // Outermost: nothing of an unsigned request is read.
        .layer(from_fn_with_state(internal.clone(), authorize))
        .with_state(internal)
}

async fn authorize(State(internal): State<Internal>, request: Request, next: Next) -> Response {
    let given = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.as_bytes().strip_prefix(b"Bearer "));
    let signed = given.is_some_and(|given| given.ct_eq(internal.secret.as_bytes()).into());
    if signed {
        next.run(request).await
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_field_names)] // the names of the wire
struct Target {
    org_id: String,
    project_id: Uuid,
    document_id: Uuid,
}

impl Target {
    fn name(&self) -> DocumentName {
        DocumentName {
            project: self.project_id,
            document: self.document_id,
        }
    }
}

fn unavailable(error: Unavailable) -> Response {
    match error {
        Unavailable::Closing => StatusCode::SERVICE_UNAVAILABLE,
        Unavailable::Failed => StatusCode::INTERNAL_SERVER_ERROR,
    }
    .into_response()
}

/// The `revision` of `collab-documents.ts` is the `seq`: every insert and delete stores a row.
async fn read(State(internal): State<Internal>, Json(target): Json<Target>) -> Response {
    match internal.rooms.read(&target.org_id, target.name()).await {
        Ok((state, seq)) => {
            Json(json!({"state": STANDARD.encode(state), "revision": seq.to_string()}))
                .into_response()
        }
        Err(error) => unavailable(error),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Write {
    #[serde(flatten)]
    target: Target,
    update: String,
    author: Author,
    if_revision: Option<String>,
}

async fn write(State(internal): State<Internal>, Json(body): Json<Write>) -> Response {
    let Ok(update) = STANDARD.decode(&body.update) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let if_seq = match body.if_revision.map(|revision| revision.parse()) {
        None => None,
        Some(Ok(seq)) => Some(seq),
        Some(Err(_)) => return StatusCode::BAD_REQUEST.into_response(),
    };
    let write = ServerWrite {
        update,
        author: body.author,
        if_seq,
    };
    let target = body.target;
    match internal
        .rooms
        .write(&target.org_id, target.name(), write)
        .await
    {
        Ok(Written::Applied) => Json(json!({"applied": true})).into_response(),
        Ok(Written::Moved) => Json(json!({"applied": false})).into_response(),
        Ok(Written::Refused) => StatusCode::UNPROCESSABLE_ENTITY.into_response(),
        Err(error) => unavailable(error),
    }
}

async fn apply_patch(State(internal): State<Internal>, Json(target): Json<Target>) -> Response {
    match internal
        .rooms
        .apply_patch(&target.org_id, target.name())
        .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => unavailable(error),
    }
}

#[derive(Deserialize)]
struct OperationBody {
    #[serde(flatten)]
    target: Target,
    operation: Operation,
}

async fn operation(State(internal): State<Internal>, Json(body): Json<OperationBody>) -> Response {
    let target = body.target;
    let answer = internal
        .rooms
        .operate(&target.org_id, target.name(), body.operation)
        .await;
    match answer {
        Ok(answer) => Json(answer).into_response(),
        Err(Failure::Invalid) => StatusCode::UNPROCESSABLE_ENTITY.into_response(),
        Err(Failure::Failed) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Broadcast {
    document_id: Uuid,
    message: String,
}

async fn broadcast(State(internal): State<Internal>, Json(body): Json<Broadcast>) -> StatusCode {
    internal
        .rooms
        .stateless(body.document_id, body.message)
        .await;
    StatusCode::NO_CONTENT
}

/// One of the three filters of `CollabConnectionFilter`; anything else closes nothing.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(clippy::struct_field_names)] // the names of the wire
struct Close {
    user_id: Option<String>,
    project_id: Option<Uuid>,
    document_id: Option<Uuid>,
}

async fn close(State(internal): State<Internal>, Json(body): Json<Close>) -> StatusCode {
    let filter = match (body.user_id, body.project_id, body.document_id) {
        (Some(user_id), None, None) => Disconnect::User(user_id),
        (Some(user_id), Some(project), None) => Disconnect::Member { user_id, project },
        (None, None, Some(document)) => Disconnect::Document(document),
        _ => return StatusCode::BAD_REQUEST,
    };
    internal.rooms.disconnect(filter).await;
    StatusCode::NO_CONTENT
}
