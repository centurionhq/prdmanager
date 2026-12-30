//! The events of a design job as a stream that resumes after `Last-Event-ID` (`api/design-jobs.ts`).
//! Session, membership and permission are read again on every poll: losing any of them ends it.

use std::{convert::Infallible, sync::Arc, time::Duration};

use axum::{
    body::{Body, Bytes},
    extract::{Extension, FromRequestParts, RawPathParams, Request, State},
    http::{header, request::Parts, HeaderName},
    response::{IntoResponse, Response},
    Router,
};
use futures_util::stream::poll_fn;
use tokio::{
    sync::mpsc,
    time::{sleep, Instant},
};
use tower::ServiceExt;

use super::{
    env::Slot,
    job_routes,
    routes::{Call, CommentRates, Stop},
    Env,
};
use crate::{
    auth::ProjectAccess, error::ApiError, jobs::Queue, permissions::Action, state::AppState,
};

const PER_USER: usize = 4;
const POLL: Duration = Duration::from_secs(1);
/// After it the stream just ends: an `EventSource` comes back with `Last-Event-ID`.
const MAX_LIFETIME: Duration = Duration::from_mins(5);
/// How long a stream stays silent before saying it is alive.
const HEARTBEAT: Duration = Duration::from_secs(15);
const PAGE: i64 = 200;

async fn call(state: &AppState, env: &Arc<Env>, mut parts: Parts) -> Result<Call, Stop> {
    let access = ProjectAccess::from_request_parts(&mut parts, state).await?;
    let params = RawPathParams::from_request_parts(&mut parts, state)
        .await
        .map_err(|_| ApiError::not_found())?;
    let params = params
        .iter()
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect();
    Ok(Call::new(
        state.clone(),
        access,
        parts,
        Bytes::new(),
        params,
        CommentRates::default(),
        env.clone(),
    ))
}

pub(super) async fn events(
    State(state): State<AppState>,
    Extension(node): Extension<Router>,
    Extension(env): Extension<Arc<Env>>,
    request: Request,
) -> Response {
    let (parts, _) = request.into_parts();
    match open(state, env, parts.clone()).await {
        Ok(response) => response,
        Err(Stop::Refuse(refusal)) => refusal.into_response(),
        Err(_) => {
            let again = Request::from_parts(parts, Body::empty());
            match node.oneshot(again).await {
                Ok(response) => response,
                Err(never) => match never {},
            }
        }
    }
}

async fn open(state: AppState, env: Arc<Env>, parts: Parts) -> Result<Response, Stop> {
    let first = call(&state, &env, parts.clone()).await?;
    job_routes::find(&first, Action::View).await?;
    let resume = parts
        .headers
        .get("last-event-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<i32>().ok())
        .unwrap_or(0)
        .max(0);
    let slot = env.streams.take(
        &first.access.user_id,
        PER_USER,
        "you are already following as many design jobs as you may at once",
    )?;
    let (sender, mut receiver) = mpsc::channel::<Bytes>(16);
    tokio::spawn(follow(state, env, parts, resume, sender, slot));
    let stream = poll_fn(move |cx| {
        receiver
            .poll_recv(cx)
            .map(|chunk| chunk.map(Ok::<_, Infallible>))
    });
    let headers = [
        (header::CONTENT_TYPE, "text/event-stream"),
        (header::CACHE_CONTROL, "no-cache, no-transform"),
        (HeaderName::from_static("x-accel-buffering"), "no"),
    ];
    Ok((headers, Body::from_stream(stream)).into_response())
}

async fn follow(
    state: AppState,
    env: Arc<Env>,
    parts: Parts,
    mut seq: i32,
    sender: mpsc::Sender<Bytes>,
    _slot: Slot,
) {
    let ends = Instant::now() + MAX_LIFETIME;
    let mut spoke = Instant::now();
    while Instant::now() < ends && !sender.is_closed() {
        match step(&state, &env, parts.clone(), &mut seq, &sender).await {
            Ok(Step::Said) => spoke = Instant::now(),
            Ok(Step::Quiet) => {
                tokio::select! {
                    () = sleep(POLL) => {}
                    () = sender.closed() => break,
                }
                if spoke.elapsed() >= HEARTBEAT {
                    let _ = sender.send(Bytes::from_static(b": alive\n\n")).await;
                    spoke = Instant::now();
                }
            }
            Err(Stop::Refuse(refusal)) => {
                tracing::debug!(reason = refusal.message(), "a job event stream ended");
                break;
            }
            Ok(Step::Done) | Err(_) => break,
        }
    }
}

enum Step {
    Said,
    Quiet,
    Done,
}

async fn step(
    state: &AppState,
    env: &Arc<Env>,
    parts: Parts,
    seq: &mut i32,
    sender: &mpsc::Sender<Bytes>,
) -> Result<Step, Stop> {
    let call = call(state, env, parts).await?;
    // The job is read before its events: once it reads as finished, no more of them are coming.
    let job = job_routes::find(&call, Action::View).await?;
    let queue = Queue::new(call.state.pool().clone(), &call.access.org_id);
    let events = queue.events_after(job.id, *seq, PAGE).await?;
    let mut said = false;
    for (number, data) in &events {
        *seq = *number;
        // What the job keeps to go on from holds file contents and tool results: it never leaves.
        if data["type"] == "checkpoint" {
            continue;
        }
        let chunk = format!("id: {number}\nevent: job\ndata: {data}\n\n");
        if sender.send(chunk.into()).await.is_err() {
            return Ok(Step::Done);
        }
        said = true;
    }
    if events.is_empty() {
        if matches!(job.status.as_str(), "succeeded" | "failed" | "cancelled") {
            let view = job_routes::view(&call, &job).await?;
            let chunk = format!("event: done\ndata: {view}\n\n");
            let _ = sender.send(chunk.into()).await;
            return Ok(Step::Done);
        }
        return Ok(Step::Quiet);
    }
    Ok(if said { Step::Said } else { Step::Quiet })
}
