//! With `PRDM_GATEWAY_ROUTES=1` (WO-1364): routes of the app that were not ported.

use axum::{
    body::{to_bytes, Bytes},
    extract::{Request, State},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use serde_json::{json, Map, Value};

use super::{feedback, work_orders, Call, Stop, BODY_LIMIT};
use crate::{
    engine,
    error::ApiError,
    permissions::Action,
    rules::{frontmatter_js::js_trim, triage},
    state::AppState,
    store::documents,
};

/// `MAX_BATCH` and the longest reason of the schemas of Node.
const MAX_IDS: usize = 200;
const MAX_REASON: usize = 2000;

#[derive(Clone, Copy)]
enum Route {
    Batch,
    Submit,
    Dismiss,
}

/// `node` still takes what cannot be written from here without having written anything.
pub(super) fn router(node: Router) -> Router<AppState> {
    let project = "/api/app/organizations/{org_slug}/projects/{project_slug}";
    let serve = |route| {
        post(
            move |State(state): State<AppState>,
                  Extension(node): Extension<Router>,
                  request: Request| handle(route, state, node, request),
        )
    };
    Router::new()
        .route(&format!("{project}/work-orders/batch"), serve(Route::Batch))
        .route(&format!("{project}/feedback"), serve(Route::Submit))
        .route(
            &format!("{project}/feedback/{{doc_id}}/dismiss"),
            serve(Route::Dismiss),
        )
        .route_layer(Extension(node))
}

async fn handle(route: Route, state: AppState, node: Router, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let Ok(body) = to_bytes(body, BODY_LIMIT).await else {
        let message = "request body exceeds the allowed limit for this endpoint";
        return ApiError::payload_too_large(message).into_response();
    };
    let again = Request::from_parts(parts.clone(), axum::body::Body::from(body.clone()));
    let task = async move {
        let call = super::call(state, parts, body).await?;
        match route {
            Route::Batch => batch(call).await,
            Route::Submit => submit(&call).await,
            Route::Dismiss => dismiss(&call).await,
        }
    };
    // In its own task: a client that goes away does not stop a write half way.
    match tokio::spawn(task).await {
        Ok(Ok(response)) => response,
        Ok(Err(Stop::Refuse(refusal) | Stop::Failed(refusal))) => refusal.into_response(),
        Ok(Err(Stop::Code(code, message))) => super::code_body(code, &message),
        Ok(Err(Stop::Node)) => match tower::ServiceExt::oneshot(node, again).await {
            Ok(response) => response,
            Err(never) => match never {},
        },
        Err(error) => ApiError::internal(error).into_response(),
    }
}

fn invalid() -> Stop {
    super::invalid("invalid body")
}

/// A string of `min` to `max` UTF-16 units, or nothing.
fn text<'a>(
    body: &'a Map<String, Value>,
    name: &str,
    min: usize,
    max: usize,
) -> Result<Option<&'a str>, Stop> {
    let fits = |text: &&str| (min..=max).contains(&text.encode_utf16().count());
    body.get(name)
        .map(|value| value.as_str().filter(fits).ok_or_else(invalid))
        .transpose()
}

/// `POST work-orders/batch`: the single route of each item, one after another. A failing item is
/// reported and does not stop the rest.
async fn batch(call: Call) -> Result<Response, Stop> {
    let body = call.body()?;
    let action = body
        .get("action")
        .and_then(Value::as_str)
        .filter(|action| ["claim", "archive"].contains(action))
        .ok_or_else(invalid)?;
    let ids: Vec<String> = body
        .get("ids")
        .and_then(Value::as_array)
        .filter(|ids| (1..=MAX_IDS).contains(&ids.len()))
        .and_then(|ids| {
            ids.iter()
                .map(|id| id.as_str().filter(|id| !id.is_empty()).map(str::to_owned))
                .collect()
        })
        .ok_or_else(invalid)?;
    let category = match body.get("category") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|c| ["resuelto_sin_commit", "descartada", "duplicada"].contains(c))
                .ok_or_else(invalid)?,
        ),
    };
    let reason = text(&body, "reason", 0, usize::MAX)?.map(js_trim);
    if reason.is_some_and(|r| !(1..=MAX_REASON).contains(&r.encode_utf16().count())) {
        return Err(invalid());
    }
    let requested = match body.get("assignee") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|a| work_orders::is_actor(a))
                .ok_or_else(invalid)?,
        ),
    };
    let archive = action == "archive";
    if archive {
        let missing: Vec<String> = [("category", category), ("reason", reason)]
            .iter()
            .filter(|(_, value)| value.is_none())
            .map(|(field, _)| format!("{field} is required to archive"))
            .collect();
        if !missing.is_empty() {
            return Err(ApiError::validation(missing.join("; ")).into());
        }
    }
    call.require(if archive {
        Action::ArchiveWorkOrder
    } else {
        Action::ClaimWorkOrder
    })?;
    let item = if archive {
        json!({ "category": category, "reason": reason })
    } else {
        json!({ "assignee": work_orders::assignee(&call, requested).await? })
    };
    // A project whose orders have a live copy is written by Node; known before anything is.
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    if work_orders::needs_node_for_work_orders(&mut tx, call.project, call.state.live_docs())
        .await?
    {
        return Err(Stop::Node);
    }
    drop(tx);

    let item = Bytes::from(item.to_string());
    let mut results = Vec::new();
    let mut applied = 0;
    for id in ids {
        let one = call.of(id.clone(), item.clone());
        let done = if archive {
            work_orders::archive(&one).await
        } else {
            work_orders::claim(&one).await
        };
        results.push(match done {
            Ok(_) => {
                applied += 1;
                json!({ "id": id, "ok": true })
            }
            Err(Stop::Failed(error)) => return Err(Stop::Failed(error)),
            Err(Stop::Refuse(error)) => {
                json!({ "id": id, "ok": false, "error": error.message() })
            }
            Err(other) => return Err(other),
        });
    }
    let (archived, claimed) = if archive { (applied, 0) } else { (0, applied) };
    let answer = json!({ "results": results, "archived": archived, "claimed": claimed });
    Ok(Json(answer).into_response())
}

/// `POST feedback`: as `submit_feedback`, wrapped in `result`.
async fn submit(call: &Call) -> Result<Response, Stop> {
    call.require(Action::SubmitFeedback)?;
    let body = call.body()?;
    text(&body, "text", 1, 20_000)?.ok_or_else(invalid)?;
    text(&body, "source", 1, 60)?.ok_or_else(invalid)?;
    text(&body, "title", 1, 300)?;
    text(&body, "customer", 0, 120)?;
    let result = feedback::submit(call).await?;
    Ok(Json(json!({ "result": result })).into_response())
}

/// `POST feedback/{id}/dismiss`: the reason is free text, unlike the tool's.
async fn dismiss(call: &Call) -> Result<Response, Stop> {
    call.require(Action::EditDocument)?;
    let body = call.body()?;
    let reason = text(&body, "reason", 0, MAX_REASON)?;
    let id = &call.id;
    let mut tx = call.begin().await?;
    let project = tx.project().clone();
    let Some(row) = documents::find(tx.conn(), project.id, id).await? else {
        return Err(super::not_found());
    };
    if row.origin == "collab" {
        return Err(feedback::pending_republish(id, "change"));
    }
    if work_orders::needs_node_for_work_orders(tx.conn(), project.id, call.state.live_docs())
        .await?
    {
        return Err(Stop::Node);
    }
    let docs = engine::scan(tx.conn(), &project).await?.docs;
    triage::dismiss(&docs, id).map_err(super::conflict)?;
    let mut update = Map::from_iter([("status".to_owned(), "dismissed".into())]);
    if let Some(reason) = reason {
        update.insert("dismiss_reason".to_owned(), reason.into());
    }
    tx.update_document(id, &update).await?;
    engine::refresh(&mut tx).await?;
    call.audit(
        tx.conn(),
        "feedback.dismissed",
        id,
        json!({ "reason": reason }),
    )
    .await?;
    call.commit(tx).await?;
    let result =
        json!({ "id": id, "status": "dismissed", "reason": reason, "applied": "immediate" });
    Ok(Json(json!({ "result": result })).into_response())
}
