//! Sending comments to the designer (`design/send-comments.ts`) and one design job by its id
//! (`api/design-jobs.ts`). The job is queued where Node's worker takes it. The list says what the model
//! and the quotas allow; the stream of events is [`super::job_events`].

use std::collections::{HashMap, HashSet};

use chrono::{NaiveTime, Utc};
use prdm_design_html::locks::all_under_lock;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    job_written::{self, State},
    requests,
    routes::{invalid_query, invalid_request, ok, Answer, Call, Stop},
    DesignError,
};
use crate::{
    designs::{is_uuid, iso},
    error::ApiError,
    jobs::{queue_position, Job, JobKind, JobsError, Limit, NewJob, Queue},
    permissions::Action,
    quotas::{today, usage},
};

/// `MAX_QUEUED_DESIGN_JOBS`: the queue is one for every organization.
const MAX_QUEUED: i64 = 5;
const MAX_SENT: usize = 20;

fn queue(call: &Call) -> Queue {
    Queue::new(call.state.pool().clone(), &call.access.org_id)
}

/// The day's and the queue's limits on design jobs.
fn limit(call: &Call) -> Limit<'static> {
    Limit {
        since: Utc::now().date_naive().and_time(NaiveTime::MIN).and_utc(),
        max: call.env.jobs_per_day,
        max_queued: Some(MAX_QUEUED),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    }
}

pub(super) async fn view(call: &Call, job: &Job) -> Result<Value, Stop> {
    let position = match job.status.as_str() {
        "queued" => queue_position(call.state.pool(), job.id).await?,
        _ => None,
    };
    let mut answer = json!({
        "id": job.id, "designId": job.design_id, "status": job.status, "attempt": job.attempt,
        "queuePosition": position, "errorCode": job.error_code, "createdAt": iso(job.created_at),
        "startedAt": job.started_at.map(iso), "finishedAt": job.finished_at.map(iso),
    });
    let finished = matches!(job.status.as_str(), "succeeded" | "failed" | "cancelled");
    if job.status == "running" || matches!(job.status.as_str(), "failed" | "cancelled") {
        let event = queue(call).latest_event_of_type(job.id, "progress").await?;
        // Of a job that stopped, only how far a planned one got.
        let event = event.filter(|event| !finished || event["screens"].is_u64());
        if let Some(progress) = event.as_ref().and_then(progress) {
            answer["progress"] = progress;
        }
    }
    let pool = call.state.pool();
    if job.status == "running" || finished {
        if let Some((used, budget)) = job_written::usage(pool, &call.access.org_id, job.id).await? {
            answer["usage"] = json!({ "used": used, "budget": budget });
        }
    }
    let org = &call.access.org_id;
    if job.status == "cancelled" {
        let (state, left) = job_written::state(pool, org, job).await?;
        answer["written"] = state.as_str().into();
        answer["saved"] = left.screens.into();
    } else if finished {
        answer["saved"] = job_written::left(pool, org, job).await?.screens.into();
    }
    answer["designIsNew"] = job_written::design_is_new(pool, org, job).await?.into();
    Ok(answer)
}

const PHASES: [&str; 5] = ["planning", "screen", "checking", "critique", "change"];

/// `progressSchema`: what a running job last said of how far it is.
fn progress(event: &Value) -> Option<Value> {
    let step = event["step"].as_u64()?;
    let total = event["total"].as_u64().filter(|total| *total > 0)?;
    let label = requests::text(&event["label"], 0, 200)?;
    let mut answer = json!({ "step": step, "total": total, "label": label });
    // A phase the client does not know would break its reading of the whole list.
    if let Some(phase) = PHASES.iter().find(|phase| event["phase"] == **phase) {
        answer["phase"] = (*phase).into();
    }
    for key in ["screen", "screens"] {
        if let Some(number) = event[key].as_u64().filter(|number| *number > 0) {
            answer[key] = number.into();
        }
    }
    if let Some(file) = requests::text(&event["file"], 1, 200) {
        answer["file"] = file.into();
    }
    if event["cut"] == true {
        answer["cut"] = true.into();
    }
    Some(answer)
}

const LIMIT_REACHED: &str = "this organization has used its daily design jobs";
const QUEUE_FULL: &str = "this organization already has as many design jobs waiting as it may; wait for one to start or cancel one";

/// Queues a design job, within the day's and the queue's limits (`enqueueDesignJob`).
async fn enqueue(call: &Call, design: Uuid, request: Value) -> Result<Value, Stop> {
    let limit = limit(call);
    let job = NewJob::new(design, request, &call.access.user_id);
    let made = match queue(call).create(&job, &limit).await {
        Ok(Some(job)) => job,
        Ok(None) => return Err(ApiError::rate_limited_because(LIMIT_REACHED).into()),
        Err(busy @ JobsError::DesignBusy) => {
            return Err(ApiError::conflict(busy.to_string()).into())
        }
        Err(JobsError::QueueFull) => return Err(ApiError::rate_limited_because(QUEUE_FULL).into()),
        Err(JobsError::Database(error)) => return Err(error.into()),
    };
    view(call, &made).await
}

/// Comments sent together to the designer: all of them or none, and none it could not act on.
pub(super) async fn send_comments(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::UseAgent).await?;
    // The job writes the design: it asks the same of whoever starts it.
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let asked = requests::object(&body, &["commentIds"], &[])
        .and_then(|body| body["commentIds"].as_array())
        .filter(|asked| (1..=MAX_SENT).contains(&asked.len()))
        .ok_or_else(invalid_request)?;
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for value in asked {
        let id = value.as_str().filter(|id| is_uuid(id));
        let id = id.ok_or_else(invalid_request)?;
        if seen.insert(id) {
            ids.push(id);
        }
    }
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let comments: Vec<(String, String, Value, String)> = sqlx::query_as(
        "SELECT id::text, path, anchor, status::text FROM design_comments WHERE design_id = $1",
    )
    .bind(design.id)
    .fetch_all(&mut *tx)
    .await?;
    let revision: i32 = sqlx::query_scalar("SELECT revision FROM design_projects WHERE id = $1")
        .bind(design.id)
        .fetch_one(&mut *tx)
        .await?;
    drop(tx);
    // All of them known before any of them is looked at.
    let chosen = ids
        .iter()
        .map(|id| comments.iter().find(|comment| comment.0 == *id))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| {
            ApiError::not_found_because("one of those comments is not of this design")
        })?;
    if chosen.iter().any(|comment| comment.3 != "open") {
        return Err(ApiError::conflict("one of those comments is already resolved").into());
    }
    let mut targets: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut on_elements = true;
    for (_, path, anchor, _) in chosen {
        match anchor["elementId"].as_str() {
            Some(element) => targets.entry(path).or_default().push(element),
            None => on_elements = false,
        }
    }
    // All of them on locked elements: there would be nothing the designer could do.
    if on_elements {
        let store = call.store();
        let locks = store.list_locks(design.id).await?;
        let mut all = true;
        for (path, elements) in targets {
            let locked: Vec<&str> = locks
                .iter()
                .filter(|lock| lock.path == path)
                .map(|lock| lock.element_id.as_str())
                .collect();
            let file = store.read_file(design.id, path).await?;
            let content = file.map_or_default(|file| file.content);
            all = all && all_under_lock(&content, &locked, &elements);
        }
        if all {
            let message = "those comments are on locked elements; unlock them to have them changed";
            return Err(ApiError::conflict(message).into());
        }
    }
    let request = json!({
        "brief": "Resolver los comentarios enviados", "change": true,
        "baseRevision": revision, "commentIds": ids,
    });
    ok(json!({ "job": enqueue(call, design.id, request).await? }))
}

/// A design job of one of this project's designs; anything else is not found.
pub(super) async fn find(call: &Call, action: Action) -> Result<Job, Stop> {
    call.require(action)?;
    let id = call.id("job_id").map_err(|_| ApiError::not_found())?;
    let job = queue(call).find(id).await?;
    let job = job
        .filter(|job| job.kind == JobKind::Design.as_str())
        .ok_or_else(ApiError::not_found)?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let ours: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM design_projects WHERE id = $1 AND project_id = $2::uuid)",
    )
    .bind(job.design_id)
    .bind(&call.access.project_id)
    .fetch_one(&mut *tx)
    .await?;
    if ours {
        Ok(job)
    } else {
        Err(ApiError::not_found().into())
    }
}

pub(super) async fn detail(call: &Call) -> Result<Answer, Stop> {
    let job = find(call, Action::View).await?;
    ok(json!({ "job": view(call, &job).await? }))
}

pub(super) async fn cancel(call: &Call) -> Result<Answer, Stop> {
    let job = find(call, Action::UseAgent).await?;
    let cancelled = queue(call).request_cancel(job.id).await?;
    let cancelled = cancelled.ok_or_else(ApiError::not_found)?;
    ok(json!({ "job": view(call, &cancelled).await? }))
}

pub(super) async fn retry(call: &Call) -> Result<Answer, Stop> {
    let job = find(call, Action::UseAgent).await?;
    if !matches!(job.status.as_str(), "failed" | "cancelled") {
        let message = "only a failed or cancelled job can be retried";
        return Err(ApiError::conflict(message).into());
    }
    ok(json!({ "job": enqueue(call, job.design_id, job.request).await? }))
}

const NOT_CANCELLED: &str = "only what a cancelled job wrote can be kept or discarded";
const NO_DISCARD: &str = "what this job wrote can no longer be discarded";
const NO_KEEP: &str = "there is nothing of this job to keep";

/// Keeps or discards what a cancelled job wrote. The same permissions as cancelling it, and the one to
/// write the design.
pub(super) async fn written(call: &Call) -> Result<Answer, Stop> {
    let job = find(call, Action::UseAgent).await?;
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let action = requests::object(&body, &["action"], &[])
        .and_then(|body| body["action"].as_str())
        .filter(|action| ["keep", "discard"].contains(action))
        .ok_or_else(invalid_request)?;
    if job.status != "cancelled" {
        return Err(ApiError::conflict(NOT_CANCELLED).into());
    }
    let (pool, org) = (call.state.pool(), &call.access.org_id);
    let (state, left) = job_written::state(pool, org, &job).await?;
    match (action, state) {
        ("keep", State::Kept) | ("discard", State::Discarded) => {}
        ("keep", State::Undecided | State::KeepOnly) => {
            job_written::record(pool, org, job.id, action).await?;
        }
        ("discard", State::Undecided) => {
            let span = left.span.ok_or_else(|| ApiError::conflict(NO_DISCARD))?;
            let user = &call.access.user_id;
            job_written::discard(&call.store(), pool, org, &job, span, user)
                .await
                // Locked or changed since it was looked at: it is the same answer.
                .map_err(|error| match error {
                    DesignError::Database(error) => Stop::from(error),
                    DesignError::Refused(..) => ApiError::conflict(NO_DISCARD).into(),
                })?;
            job_written::record(pool, org, job.id, action).await?;
        }
        ("keep", _) => return Err(ApiError::conflict(NO_KEEP).into()),
        _ => return Err(ApiError::conflict(NO_DISCARD).into()),
    }
    ok(json!({ "job": view(call, &job).await? }))
}

const NO_MODEL: &str =
    "La generación de diseños no está disponible: este servidor no tiene un modelo configurado.";

/// The design jobs of the project, the last 20, with what the model and the quotas allow.
pub(super) async fn list(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let query = call.query();
    query
        .only(&["conversationId"])
        .map_err(|_| invalid_query())?;
    let conversation = query.uuid("conversationId").map_err(|_| invalid_query())?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT j.id FROM agent_jobs j JOIN design_projects d ON d.id = j.design_id \
         WHERE j.kind = $1 AND d.org_id = $2 AND d.project_id = $3::uuid \
         AND ($4::uuid IS NULL OR d.conversation_id = $4::uuid) \
         ORDER BY j.created_at DESC, j.id DESC LIMIT 20",
    )
    .bind(JobKind::Design.as_str())
    .bind(&call.access.org_id)
    .bind(&call.access.project_id)
    .bind(conversation)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    let queue = queue(call);
    let mut jobs = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(job) = queue.find(id).await? {
            jobs.push(view(call, &job).await?);
        }
    }
    let (chat, design) = usage(call.state.pool(), &call.access.org_id, today()).await?;
    let enabled = call.env.model;
    let (waiting, created) = queue.standing(&limit(call)).await?;
    ok(json!({
        "jobs": jobs,
        "availability": { "enabled": enabled, "reason": (!enabled).then_some(NO_MODEL) },
        "quota": {
            "chat": { "used": chat, "limit": call.env.chat_tokens },
            "design": { "used": design, "limit": call.env.design_tokens },
        },
        // What a card that asks for several designs is checked against.
        "room": {
            "queue": (MAX_QUEUED - waiting).max(0),
            "screens": call.env.screens_left(created, design),
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_says_only_phases_the_client_knows() {
        let said = json!({
            "type": "progress", "step": 2, "total": 3, "label": "x", "phase": "screen",
            "screen": 1, "screens": 2, "file": "index.html", "cut": true,
        });
        let mut expected = said.clone();
        expected.as_object_mut().unwrap().remove("type");
        assert_eq!(progress(&said), Some(expected));
        let other = json!({ "step": 1, "total": 3, "label": "x", "phase": "write" });
        assert_eq!(
            progress(&other),
            Some(json!({ "step": 1, "total": 3, "label": "x" }))
        );
    }
}
