//! Baseline mode (`engine/baseline-gate.ts`): who earns it, what it writes, and the admin's
//! exception for a head that does not descend from the registered one.

use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Request, State},
    http::header,
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{types::Json as Stored, PgConnection};
use uuid::Uuid;

use super::{
    governance::is_sha,
    oidc, read, refusal,
    reports::{result, upsert_commits, Report},
    strict, Ctx,
};
use crate::{
    auth::{ProjectAccess, Scope, Token, TokenKind},
    collab::live::{takes_over, LiveDocs},
    engine::{self, EngineTx, Project},
    error::ApiError,
    forwarded,
    orgs::Settings,
    permissions::Action,
    state::AppState,
    store::{self, audit, StoreError},
};

/// The default body limit of Fastify.
const BODY_LIMIT: usize = 1024 * 1024;

pub(super) fn router() -> Router<AppState> {
    Router::new().route(
        "/api/app/organizations/{org_slug}/projects/{project_slug}/code-reports/force-push-overrides",
        post(authorize),
    )
}

/// What a CI report has to prove.
pub(super) struct Candidate {
    repository_id: u64,
    owner_id: u64,
    branch: String,
}

/// `None`: this report can only be a preview, whatever OIDC token it brings.
pub(super) fn candidate(token: &Token, settings: &Settings, report: &Report) -> Option<Candidate> {
    let trusted = token.kind == TokenKind::ProjectCi
        && token.require(Scope::ReportsBaseline).is_ok()
        && report.client.hash_algo_version == settings.hash_algo_version;
    Some(Candidate {
        repository_id: settings.github_repository_id.filter(|_| trusted)?,
        owner_id: settings.github_owner_id?,
        branch: settings.default_branch.clone(),
    })
}

/// A baseline report sets work order statuses; on one open in an editor only Node can, unless
/// `prdm-collab` can be told.
pub(super) async fn open_work_order(
    conn: &mut PgConnection,
    project: Uuid,
    live: Option<&LiveDocs>,
) -> Result<bool, sqlx::Error> {
    if takes_over(conn, live).await? {
        return Ok(false);
    }
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM documents \
         WHERE project_id = $1 AND kind = 'WO' AND origin = 'collab')",
    )
    .bind(project)
    .fetch_one(conn)
    .await
}

/// Whether the OIDC token holds and had not been used.
pub(super) async fn verified(
    state: &AppState,
    ctx: &Ctx,
    candidate: &Candidate,
    token: &str,
    report: &Report,
) -> Result<bool, sqlx::Error> {
    let expected = oidc::Expected {
        audience: &ctx.audience,
        repository_id: candidate.repository_id,
        owner_id: candidate.owner_id,
        branch: &candidate.branch,
        head_sha: &report.head_sha,
    };
    let Some(verified) = oidc::verify(&ctx.jwks, token, &expected).await else {
        return Ok(false);
    };
    let claimed = sqlx::query(
        "INSERT INTO oidc_used_jtis (jti, expires_at) VALUES ($1, $2) ON CONFLICT (jti) DO NOTHING",
    )
    .bind(verified.jti)
    .bind(verified.expires)
    .execute(state.pool())
    .await?;
    Ok(claimed.rows_affected() == 1)
}

/// Whether `target` is reachable from the head through the parents the report gives.
fn descends(report: &Report, target: &str) -> bool {
    let parents: HashMap<&str, &[String]> = report
        .commits
        .iter()
        .map(|commit| (commit.sha.as_str(), commit.parents.as_slice()))
        .collect();
    let mut stack = vec![report.head_sha.as_str()];
    let mut visited = HashSet::new();
    while let Some(sha) = stack.pop() {
        if sha == target {
            return true;
        }
        if visited.insert(sha) {
            stack.extend(
                parents
                    .get(sha)
                    .into_iter()
                    .copied()
                    .flatten()
                    .map(String::as_str),
            );
        }
    }
    false
}

/// Writes what a baseline report says and refreshes the project, in one transaction. `None`: its
/// head regresses and no admin allowed it; nothing is written then.
pub(super) async fn write(
    state: &AppState,
    ctx: &Ctx,
    token: &str,
    project: &Project,
    report: &Report,
) -> Result<Option<Value>, StoreError> {
    let mut tx = EngineTx::begin(state.pool(), project.clone()).await?;
    let registered: Option<Option<String>> = sqlx::query_scalar(
        "SELECT latest_baseline_head_sha FROM project_code_state WHERE project_id = $1",
    )
    .bind(project.id)
    .fetch_optional(tx.conn())
    .await?;
    if registered
        .flatten()
        .is_some_and(|head| !descends(report, &head))
    {
        let consumed =
            sqlx::query("DELETE FROM force_push_overrides WHERE project_id = $1 AND head_sha = $2")
                .bind(project.id)
                .bind(&report.head_sha)
                .execute(tx.conn())
                .await?;
        if consumed.rows_affected() == 0 {
            return Ok(None);
        }
    }
    let result = result(tx.conn(), project, "baseline", report).await?;
    upsert_commits(tx.conn(), project.id, token, "baseline", report).await?;
    record_head(tx.conn(), project.id, report).await?;
    let report_id = result["reportId"].as_str().unwrap_or_default();
    replace_refs(tx.conn(), project.id, report_id, report).await?;
    engine::refresh(&mut tx).await?;
    if tx.needs_node_for_live_docs(state.live_docs()).await? {
        // A work order was opened since it was looked at: the retry goes to Node.
        return Err(StoreError::Refused(
            "a work order was opened in an editor meanwhile".to_owned(),
        ));
    }
    tx.commit(ctx.graph.as_ref()).await?;
    Ok(Some(result))
}

/// `recordBaselineHead`: the hashes are merged, and the graph is behind without a new version.
async fn record_head(
    conn: &mut PgConnection,
    project: Uuid,
    report: &Report,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO project_code_state AS s (project_id, org_id, impacts_hashes, \
         latest_baseline_head_sha, latest_baseline_branch, latest_baseline_reported_at, \
         governed_warnings) VALUES ($1, NULLIF(current_setting('app.org_id', true), ''), $2, $3, \
         $4, date_trunc('milliseconds', clock_timestamp()), $5) \
         ON CONFLICT (project_id) DO UPDATE SET \
         impacts_hashes = coalesce(s.impacts_hashes, '{}'::jsonb) || excluded.impacts_hashes, \
         latest_baseline_head_sha = excluded.latest_baseline_head_sha, \
         latest_baseline_branch = excluded.latest_baseline_branch, \
         latest_baseline_reported_at = excluded.latest_baseline_reported_at, \
         governed_warnings = excluded.governed_warnings",
    )
    .bind(project)
    .bind(Stored(&report.impacts_hashes))
    .bind(&report.head_sha)
    .bind(&report.branch)
    .bind(Stored(&report.governed_warnings))
    .execute(&mut *conn)
    .await?;
    sqlx::query("UPDATE projects SET graph_dirty = true WHERE id = $1")
        .bind(project)
        .execute(conn)
        .await?;
    Ok(())
}

/// `replaceProjectCodeRefs`, per blueprint the report names.
async fn replace_refs(
    conn: &mut PgConnection,
    project: Uuid,
    report_id: &str,
    report: &Report,
) -> Result<(), sqlx::Error> {
    let algo = i32::try_from(report.client.hash_algo_version).unwrap_or(i32::MAX);
    for entry in &report.governed {
        sqlx::query("DELETE FROM project_code_refs WHERE project_id = $1 AND blueprint_id = $2")
            .bind(project)
            .bind(&entry.blueprint_id)
            .execute(&mut *conn)
            .await?;
        for code in &entry.refs {
            sqlx::query(
                "INSERT INTO project_code_refs (project_id, org_id, blueprint_id, ref_key, path, \
                 symbol, hash, hash_algo_version, report_id, head_sha) VALUES ($1, \
                 NULLIF(current_setting('app.org_id', true), ''), $2, $3, $4, $5, $6, $7, \
                 $8::uuid, $9)",
            )
            .bind(project)
            .bind(&entry.blueprint_id)
            .bind(&code.key)
            .bind(&code.path)
            .bind(&code.symbol)
            .bind(&code.hash)
            .bind(algo)
            .bind(report_id)
            .bind(&report.head_sha)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Override {
    head_sha: String,
}

/// `POST .../force-push-overrides`: a project admin allows one head, once.
async fn authorize(
    State(state): State<AppState>,
    Extension(ctx): Extension<Ctx>,
    access: ProjectAccess,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
) -> Response {
    if let Err(refused) = access.require(Action::ManageCiTokens) {
        return refused.into_response();
    }
    let (parts, body) = request.into_parts();
    let body = match read(body, BODY_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let Some(Override { head_sha }) =
        strict::<Override>(&parts.headers, &body).filter(|body| is_sha(&body.head_sha))
    else {
        return refusal(&parts.headers, &body, "invalid body");
    };
    let ip = forwarded::client_ip(&parts.headers, peer.ip(), ctx.trust_proxy);
    let user_agent = parts
        .headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok());
    let stored = async {
        let project: Uuid = access
            .project_id
            .parse()
            .map_err(|_| StoreError::Refused("not a project id".to_owned()))?;
        let mut tx = store::tenant(state.pool(), &access.org_id).await?;
        sqlx::query(
            "INSERT INTO force_push_overrides (project_id, org_id, head_sha, authorized_by) \
             VALUES ($1, $2, $3, $4) ON CONFLICT (project_id, head_sha) DO NOTHING",
        )
        .bind(project)
        .bind(&access.org_id)
        .bind(&head_sha)
        .bind(&access.user_id)
        .execute(&mut *tx)
        .await?;
        let entry = audit::Entry {
            project_id: Some(project),
            actor_type: "user".to_owned(),
            actor_id: access.user_id.clone(),
            action: "code_report.force_push_override_authorized".to_owned(),
            target: head_sha.clone(),
            ip: Some(ip.to_string()),
            user_agent: user_agent.map(str::to_owned),
            ..audit::Entry::default()
        };
        audit::record(&mut tx, &entry).await?;
        tx.commit().await?;
        Ok::<_, StoreError>(())
    };
    match stored.await {
        Ok(()) => Json(json!({ "headSha": head_sha })).into_response(),
        Err(error) => ApiError::internal(error).into_response(),
    }
}
