//! `GET .../governance` and `POST .../policy-docs` (`governance.ts` and `policy-docs.ts`): what
//! `prdm sync` reads.

use std::collections::HashMap;

use axum::{
    body::Body,
    extract::{Path, Request, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::types::Json as Stored;
use uuid::Uuid;

use super::{forward, read, strict, token_project, Ctx};
use crate::{
    auth::{BearerAuth, Scope, Token},
    error::ApiError,
    orgs::Settings,
    permissions::Action,
    state::AppState,
    store::code_state::iso,
};

/// `MAX_POLICY_DOCS_BODY_BYTES` and `MAX_POLICY_DOCS_SHAS`.
const BODY_LIMIT: usize = 32 * 1024;
const MAX_SHAS: usize = 500;

pub(super) fn router() -> Router<AppState> {
    Router::new()
        .route(
            "/api/v1/projects/{graph_project_id}/governance",
            get(governance),
        )
        .route(
            "/api/v1/projects/{graph_project_id}/policy-docs",
            post(policy_docs),
        )
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Document {
    #[serde(rename = "id")]
    doc_id: String,
    source_path: String,
    content: String,
}

async fn governance(
    State(state): State<AppState>,
    State(auth): State<BearerAuth>,
    token: Token,
    Path(graph_project_id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let project = token_project(
        &state,
        &auth,
        &headers,
        &token,
        Scope::GovernanceRead,
        &graph_project_id,
        Some(Action::View),
    );
    let project = match project.await {
        Ok(project) => project,
        Err(refused) => return refused,
    };
    published(&state, &token.org_id, project, &headers)
        .await
        .unwrap_or_else(IntoResponse::into_response)
}

async fn published(
    state: &AppState,
    org_id: &str,
    project: Uuid,
    headers: &HeaderMap,
) -> Result<Response, ApiError> {
    let mut tx = state.tenant(org_id).await?;
    let (version, Stored(settings)): (i64, Stored<Value>) =
        sqlx::query_as("SELECT graph_version, settings FROM projects WHERE id = $1")
            .bind(project)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(ApiError::not_found())?;
    let etag = format!("\"{version}\"");
    let cached = headers.get(header::IF_NONE_MATCH);
    if cached.is_some_and(|value| value.as_bytes() == etag.as_bytes()) {
        return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, etag)]).into_response());
    }
    let documents: Vec<Document> = sqlx::query_as(
        "SELECT doc_id, source_path, published_raw AS content FROM documents
         WHERE project_id = $1 AND workflow_state = 'published' AND published_raw IS NOT NULL",
    )
    .bind(project)
    .fetch_all(&mut *tx)
    .await?;
    let settings = Settings::deserialize(settings).map_err(ApiError::internal)?;
    let body = json!({
        "graphVersion": version.to_string(),
        "settings": settings,
        "documents": documents,
    });
    Ok(([(header::ETAG, etag)], Json(body)).into_response())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Shas {
    shas: Vec<String>,
}

/// `[0-9a-f]{7,40}`.
pub(super) fn is_sha(text: &str) -> bool {
    (7..=40).contains(&text.len()) && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

async fn policy_docs(
    State(state): State<AppState>,
    State(auth): State<BearerAuth>,
    Extension(ctx): Extension<Ctx>,
    token: Token,
    Path(graph_project_id): Path<String>,
    request: Request<Body>,
) -> Response {
    let (parts, body) = request.into_parts();
    let project = token_project(
        &state,
        &auth,
        &parts.headers,
        &token,
        Scope::GovernanceRead,
        &graph_project_id,
        Some(Action::View),
    );
    let project = match project.await {
        Ok(project) => project,
        Err(refused) => return refused,
    };
    let body = match read(body, BODY_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let shas = strict::<Shas>(&parts.headers, &body)
        .map(|body| body.shas)
        .filter(|shas| (1..=MAX_SHAS).contains(&shas.len()) && shas.iter().all(|s| is_sha(s)));
    let Some(shas) = shas else {
        return forward(&ctx, parts, body).await;
    };
    documents_at(&state, &token.org_id, project, &shas)
        .await
        .unwrap_or_else(IntoResponse::into_response)
}

/// The documents as they were when the server first saw each commit, or now if it never did. Never at
/// the date the commit claims. To the millisecond, as the `Date` of Node.
async fn documents_at(
    state: &AppState,
    org_id: &str,
    project: Uuid,
    shas: &[String],
) -> Result<Response, ApiError> {
    let mut tx = state.tenant(org_id).await?;
    let seen: Vec<(String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT sha, date_trunc('milliseconds', first_seen_at) FROM commits
         WHERE project_id = $1 AND sha = ANY($2)",
    )
    .bind(project)
    .bind(shas)
    .fetch_all(&mut *tx)
    .await?;
    let seen: HashMap<String, DateTime<Utc>> = seen.into_iter().collect();
    let now = DateTime::from_timestamp_millis(Utc::now().timestamp_millis()).unwrap_or_default();
    let evaluated: Vec<DateTime<Utc>> = shas
        .iter()
        .map(|sha| seen.get(sha).copied().unwrap_or(now))
        .collect();
    let mut instants = evaluated.clone();
    instants.sort_unstable();
    instants.dedup();

    let rows: Vec<(i64, String, String, String)> = sqlx::query_as(
        "SELECT t.idx, d.doc_id, d.source_path, v.rendered_markdown
         FROM unnest($2::timestamptz[]) WITH ORDINALITY t(at, idx)
         CROSS JOIN documents d
         JOIN LATERAL (
           SELECT rendered_markdown FROM document_versions
           WHERE document_id = d.id AND created_at <= t.at
           ORDER BY created_at DESC LIMIT 1
         ) v ON true
         WHERE d.project_id = $1",
    )
    .bind(project)
    .bind(&instants)
    .fetch_all(&mut *tx)
    .await?;
    let mut at: Vec<Vec<Value>> = vec![Vec::new(); instants.len()];
    for (idx, id, source_path, content) in rows {
        let list = usize::try_from(idx - 1).ok().and_then(|i| at.get_mut(i));
        if let Some(list) = list {
            list.push(json!({ "id": id, "sourcePath": source_path, "content": content }));
        }
    }
    let results: Vec<Value> = shas
        .iter()
        .zip(evaluated)
        .map(|(sha, instant)| {
            let documents = instants.binary_search(&instant).ok().map(|i| &at[i]);
            json!({ "sha": sha, "evaluatedAt": iso(instant), "documents": documents })
        })
        .collect();
    Ok(Json(json!({ "results": results })).into_response())
}
