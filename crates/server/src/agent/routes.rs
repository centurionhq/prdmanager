//! `POST .../agent/messages` and `.../agent/stop`. A turn runs on its own task: a reader that goes away
//! does not stop it. A session that ends does.

use std::{
    collections::BTreeMap,
    convert::Infallible,
    sync::{Arc, PoisonError},
    time::{Duration, Instant},
};

use axum::{
    body::{Body, Bytes},
    extract::{Path, State},
    http::{header, HeaderMap, HeaderValue},
    response::{IntoResponse, Response},
    Extension, Json,
};
use prdm_agent::{
    begin_turn, sse_frame, BeginError, Caller, Limits, Meter, Prepared, QuotaError, Refused,
    TurnDeps, TurnGuard,
};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use super::{
    prompt,
    store::{DailyQuota, Transcript},
    tools::DocTools,
    Shared, RATE_WINDOW,
};
use crate::{
    auth::{ProjectAccess, Session, SessionAuth},
    derived,
    error::ApiError,
    permissions::Action,
    quotas,
    state::AppState,
    store::documents,
};

/// `AGENT_USER_MESSAGE_MAX_LENGTH`, in UTF-16 units.
const MAX_MESSAGE: usize = 8 * 1024;
/// The most `max_tokens` takes; a chat answer cut by it is asked to go on twice.
pub(super) const MAX_CONTINUATIONS: u32 = 2;
pub(super) const CONTINUE_INSTRUCTION: &str = "Tu respuesta anterior se cortó por el límite de salida y la llamada cortada no se ejecutó. Seguí donde quedaste, sin repetir lo ya hecho, y partí el cambio en llamadas más chicas. Con edit_draft: una sección por llamada, nombrándola con \"section\" en lugar de citar su texto.";
/// How often the session of a running turn is looked at again. Node, which may serve the sign-out, cannot
/// tell this process.
const SESSION_CHECK: Duration = Duration::from_secs(5);

fn invalid_body() -> ApiError {
    ApiError::validation("invalid body")
}

pub(super) fn turn_id(value: &str) -> bool {
    (1..=100).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

async fn document(
    state: &AppState,
    access: &ProjectAccess,
    params: &BTreeMap<String, String>,
) -> Result<documents::Document, ApiError> {
    let doc_id = params.get("doc_id").ok_or_else(ApiError::not_found)?;
    let project = access.project_id.parse().map_err(ApiError::internal)?;
    let mut tx = state.tenant(&access.org_id).await?;
    documents::find(&mut tx, project, doc_id)
        .await?
        .ok_or_else(ApiError::not_found)
}

pub(super) async fn stop(
    State(state): State<AppState>,
    Extension(shared): Extension<Arc<Shared>>,
    access: ProjectAccess,
    Path(params): Path<BTreeMap<String, String>>,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::UseAgent)?;
    let body: Value = serde_json::from_slice(&body).map_err(|_| invalid_body())?;
    let turn = body
        .as_object()
        .filter(|object| object.len() == 1)
        .and_then(|object| object.get("turnId")?.as_str())
        .filter(|id| turn_id(id))
        .ok_or_else(invalid_body)?;
    let document = document(&state, &access, &params).await?;
    let stopped = shared
        .settings
        .turns
        .stop(&access.user_id, &document.id.to_string(), turn)
        .await;
    Ok(Json(json!({ "stopped": stopped })))
}

/// `429` with `retry-after` once a person asks more often than the minute allows.
pub(super) fn limited(shared: &Shared, user: &str) -> Option<Response> {
    let now = Instant::now();
    let mut rate = shared.rate.lock().unwrap_or_else(PoisonError::into_inner);
    let key = user.to_owned();
    let max = shared.settings.requests_per_minute;
    if rate.count(key.clone(), now, max, RATE_WINDOW) {
        return None;
    }
    let mut response = ApiError::rate_limited().into_response();
    let seconds = rate.seconds_left(&key, now, RATE_WINDOW);
    response
        .headers_mut()
        .insert(header::RETRY_AFTER, HeaderValue::from(seconds));
    Some(response)
}

/// The `409` of a turn that may not start.
pub(super) fn refused(refusal: &Refused) -> ApiError {
    ApiError::conflict(match refusal {
        Refused::Busy => "an agent conversation is already streaming for this user",
        Refused::Draining => "El servidor se está reiniciando. Probá de nuevo en un minuto.",
    })
}

/// Everything a turn owns.
struct Turn {
    state: AppState,
    shared: Arc<Shared>,
    access: ProjectAccess,
    params: BTreeMap<String, String>,
    headers: HeaderMap,
    session: Session,
    document: documents::Document,
    message: String,
    guard: TurnGuard,
}

pub(super) async fn message(
    State(state): State<AppState>,
    Extension(shared): Extension<Arc<Shared>>,
    access: ProjectAccess,
    Path(params): Path<BTreeMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    access.require(Action::UseAgent)?;
    let message = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|body| body.get("message")?.as_str().map(str::to_owned))
        .filter(|m| !m.is_empty() && m.encode_utf16().count() <= MAX_MESSAGE)
        .ok_or_else(invalid_body)?;
    if let Some(refusal) = limited(&shared, &access.user_id) {
        return Ok(refusal);
    }
    let document = document(&state, &access, &params).await?;
    let session = SessionAuth::from_ref_state(&state)
        .optional(&headers)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let asked = headers
        .get("x-construir-turn")
        .and_then(|value| value.to_str().ok())
        .filter(|id| turn_id(id))
        .unwrap_or_default();
    let guard = shared
        .settings
        .turns
        .begin(&access.user_id, &document.id.to_string(), asked)
        .map_err(|refusal| refused(&refusal))?;

    let (ready, started) = oneshot::channel();
    let (frames, mut stream) = mpsc::unbounded_channel::<String>();
    let turn = Turn {
        state,
        shared,
        access,
        params,
        headers,
        session,
        document,
        message,
        guard,
    };
    tokio::spawn(run(turn, ready, frames));
    started.await.map_err(ApiError::internal)??;

    let body = futures_util::stream::poll_fn(move |context| {
        stream
            .poll_recv(context)
            .map(|frame| frame.map(Ok::<_, Infallible>))
    });
    Ok((
        [
            (header::CONTENT_TYPE, "text/event-stream"),
            (header::CACHE_CONTROL, "no-cache, no-transform"),
            (header::HeaderName::from_static("x-accel-buffering"), "no"),
        ],
        Body::from_stream(body),
    )
        .into_response())
}

/// Cuts the person's turn once their session is gone. It never returns.
pub(super) async fn watch_session(
    auth: &SessionAuth,
    headers: &HeaderMap,
    shared: &Shared,
    user: &str,
) -> Infallible {
    loop {
        tokio::time::sleep(SESSION_CHECK).await;
        // A database that fails to answer says nothing about the session.
        if matches!(auth.optional(headers).await, Ok(None)) {
            shared.settings.turns.abort_user(user);
        }
    }
}

/// What stopped the turn before its stream opened, as the answer of the request.
pub(super) fn refusal(error: BeginError<ApiError>) -> ApiError {
    match error {
        BeginError::Quota(QuotaError::OrganizationExceeded) => {
            ApiError::rate_limited_because("this organization has used its daily token budget")
        }
        BeginError::Quota(QuotaError::GlobalExceeded) => {
            ApiError::rate_limited_because("the shared daily token budget is exhausted")
        }
        BeginError::Quota(QuotaError::Unavailable) => {
            ApiError::internal("the token quota could not be read")
        }
        BeginError::Prepare(error) => error,
        BeginError::Store(error) => ApiError::internal(error.0),
    }
}

async fn run(
    turn: Turn,
    ready: oneshot::Sender<Result<(), ApiError>>,
    frames: mpsc::UnboundedSender<String>,
) {
    let Turn {
        state,
        shared,
        access,
        params,
        headers,
        session,
        document,
        message,
        guard,
    } = turn;
    let day = quotas::today();
    let quota = DailyQuota {
        pool: state.pool().clone(),
        org: access.org_id.clone(),
        limits: shared.settings.limits,
        day,
    };
    let transcript = Transcript::new(state.pool().clone(), access.org_id.clone());
    let tools = DocTools::new(
        state.clone(),
        access.clone(),
        &params,
        &document,
        &transcript,
    );
    let limits = Limits {
        max_completion_tokens: prdm_agent::deepseek::MAX_OUTPUT_TOKENS,
        max_continuations: MAX_CONTINUATIONS,
        continue_instruction: CONTINUE_INSTRUCTION.into(),
        ..Limits::default()
    };
    let deps = TurnDeps {
        llm: &shared.llm,
        tools: &tools,
        hooks: &(),
        quota: &quota,
        transcript: &transcript,
        caller: Caller {
            agent: "editor",
            id: format!("{}/{}", document.id, Uuid::new_v4()),
        },
        model: shared.settings.model.clone(),
        reservation_tokens: u64::try_from(shared.settings.reservation_tokens).unwrap_or_default(),
        limits,
        reasoning_effort: None,
        signal: guard.signal.clone(),
        side: Meter::default(),
    };
    let prepare = async {
        let project = derived::project(&state, &access.org_id, &access.project_id).await?;
        let prior = transcript
            .open(&access.project_id, document.id, &access.user_id)
            .await?;
        let slug = |name: &str| params.get(name).map_or_default(String::as_str);
        Ok::<_, ApiError>(Prepared {
            system_prompt: prompt::system(&prompt::Context {
                doc_id: &document.doc_id,
                kind: &document.kind,
                workflow_state: &document.workflow_state,
                project_slug: slug("project_slug"),
                org_slug: slug("org_slug"),
                today: &day.format("%Y-%m-%d").to_string(),
                document_title: &document.title,
                project_name: &project.name,
                user_handle: &session.name,
            }),
            prior,
            user_message: message.clone(),
            ..Prepared::default()
        })
    };
    let started = match begin_turn(deps, prepare).await {
        Ok(started) => started,
        Err(error) => {
            drop(guard);
            let _ = ready.send(Err(refusal(error)));
            return;
        }
    };
    let _ = ready.send(Ok(()));
    let auth = SessionAuth::from_ref_state(&state);
    // A reader that went away is ignored: the turn is saved all the same.
    let mut emit = |event| {
        let _ = frames.send(sse_frame(&event));
    };
    tokio::select! {
        _ = started.run(&mut emit) => {}
        never = watch_session(&auth, &headers, &shared, &access.user_id) => match never {},
    }
    transcript.touch().await;
    // Freed before the stream closes, so the next message is not refused.
    drop(guard);
}
