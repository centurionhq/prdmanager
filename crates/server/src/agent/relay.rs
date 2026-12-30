//! The turns of Construir run in Node, which writes the drafts through its collaboration server. The
//! gateway holds the person's place while it relays one, so that the limit of one turn at a time covers
//! both chats.

use std::sync::Arc;

use axum::{
    body::Body,
    extract::{Path, Request, State},
    response::{IntoResponse, Response},
    Extension, Router,
};
use futures_util::StreamExt;
use tower::ServiceExt;

use super::{
    routes::{limited, refused},
    Shared,
};
use crate::{
    api::{finish, SecurityHeaders},
    auth::SessionAuth,
    state::AppState,
};

#[derive(Clone)]
pub(super) struct Upstream(pub(super) Router);

pub(super) async fn construir_turn(
    State(state): State<AppState>,
    Extension(shared): Extension<Arc<Shared>>,
    Extension(upstream): Extension<Upstream>,
    Extension(headers): Extension<SecurityHeaders>,
    Path(params): Path<std::collections::BTreeMap<String, String>>,
    request: Request,
) -> Response {
    turn(&state, &shared, upstream, &headers, &params, request).await
}

/// Relays a turn while holding the person's place.
pub(super) async fn turn(
    state: &AppState,
    shared: &Shared,
    upstream: Upstream,
    headers: &SecurityHeaders,
    params: &std::collections::BTreeMap<String, String>,
    request: Request,
) -> Response {
    let session = SessionAuth::from_ref_state(state)
        .optional(request.headers())
        .await;
    // Without a session there is nobody to count: Node refuses it.
    let user = match session {
        Ok(Some(session)) => session.user_id,
        Ok(None) => return send(upstream, request).await,
        Err(error) => return error.into_response(),
    };
    // Node counts its own requests too; here they count with those of the document chat.
    if let Some(refusal) = limited(shared, &user) {
        return finish(State(headers.clone()), refusal).await;
    }
    let conversation = params.get("conversation_id").map_or("", String::as_str);
    let guard = match shared.settings.turns.begin(&user, conversation, "") {
        Ok(guard) => guard,
        Err(refusal) => {
            return finish(State(headers.clone()), refused(&refusal).into_response()).await
        }
    };
    let response = send(upstream, request).await;
    let signal = guard.signal.clone();
    // The guard lives as long as the stream; a shutdown that runs out of patience cuts it.
    let (parts, body) = response.into_parts();
    let body = body
        .into_data_stream()
        .take_until(Box::pin(async move { signal.fired().await }));
    let body = futures_util::stream::unfold((Box::pin(body), guard), |(mut body, guard)| async {
        body.next().await.map(|frame| (frame, (body, guard)))
    });
    Response::from_parts(parts, Body::from_stream(body))
}

pub(super) async fn send(upstream: Upstream, request: Request) -> Response {
    match upstream.0.oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    }
}
