//! The remote MCP surface (SDD-178): `POST /mcp` as `packages/server/src/api/mcp-remote.ts` answers it.
//!
//! With `PRDM_GATEWAY_ROUTES=1` every message is answered by [`protocol`], refusals included. Without
//! it the gateway takes only a single, well-formed `tools/call` of a tool it owns, and everything else
//! goes to Node untouched.
//!
//! The 120 calls a minute of a token are counted here and in Node apart.

mod native;
mod protocol;
mod reads;
mod schema;
mod tools;

use std::sync::{Arc, Mutex};

use axum::{
    body::{to_bytes, Body, Bytes},
    extract::{FromRef, FromRequestParts, RawPathParams, Request, State},
    http::{header, request::Parts, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use rmcp::{
    model::CallToolResult,
    transport::{
        streamable_http_server::session::never::NeverSessionManager, StreamableHttpServerConfig,
        StreamableHttpService,
    },
};
use serde_json::{Map, Value};
use tower::ServiceExt;
use tower_http::catch_panic::CatchPanicLayer;

use crate::{
    api::{finish, SecurityHeaders},
    auth::{BearerAuth, OrgRole, ProjectAccess, Scope, Token, TokenKind, Windows},
    design,
    error::ApiError,
    permissions::ProjectRole,
    state::AppState,
    writes,
};

/// The default body limit of Fastify, which Node keeps on these routes.
const BODY_LIMIT: usize = 1024 * 1024;
/// Versions that both SDKs serve without per-request metadata.
const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type Calls = Arc<Mutex<Windows<String>>>;

#[derive(Clone)]
struct Mcp {
    node: Router,
    headers: SecurityHeaders,
    calls: Calls,
    /// `PRDM_GATEWAY_ROUTES`.
    native: bool,
    /// `PRDM_GATEWAY_DESIGN`: without `native`, the design tools are served here too.
    design: bool,
}

/// `node` takes what is not answered here.
pub(crate) fn router(
    node: Router,
    headers: SecurityHeaders,
    native: bool,
    design: bool,
) -> Router<AppState> {
    let mcp = Mcp {
        node,
        headers,
        calls: Arc::default(),
        native,
        design,
    };
    let mut methods = post(mcp_post);
    if native {
        methods = methods.get(not_allowed).delete(not_allowed);
    }
    Router::new()
        .route("/mcp", methods.clone())
        .route("/mcp/{graph_project_id}", methods)
        .route_layer(Extension(mcp))
        .route_layer(CatchPanicLayer::custom(|_| {
            ApiError::internal("a handler panicked").into_response()
        }))
}

async fn mcp_post(
    State(state): State<AppState>,
    Extension(mcp): Extension<Mcp>,
    request: Request,
) -> Response {
    let (mut parts, body) = request.into_parts();
    let graph_project_id = RawPathParams::from_request_parts(&mut parts, &state)
        .await
        .ok()
        .and_then(|params| params.iter().next().map(|(_, value)| value.to_owned()));
    // Node refuses a larger body before it looks at anything else.
    let Ok(body) = to_bytes(body, BODY_LIMIT).await else {
        let message = "request body exceeds the allowed limit for this endpoint";
        let refusal = ApiError::payload_too_large(message).into_response();
        return finish(State(mcp.headers), refusal).await;
    };
    let of_project = graph_project_id.is_some();
    let design_call = (mcp.design && of_project && accepted_headers(&parts.headers))
        .then(|| design_call(&body))
        .flatten();
    if !mcp.native && design_call.is_none() && !is_own_call(&parts.headers, &body, of_project) {
        return forward(mcp.node, parts, body).await;
    }
    let caller = match caller(&state, &mut parts).await {
        Ok(caller) => caller,
        Err(refusal) => return finish(State(mcp.headers), refusal).await,
    };
    let project = match &graph_project_id {
        Some(id) => match project_of(&state, &caller, id).await {
            Ok(project) => Some(project),
            Err(refusal) => return finish(State(mcp.headers), refusal).await,
        },
        None => None,
    };
    let mut handler = tools::Tools::new(
        state.clone(),
        caller.clone(),
        project.clone(),
        mcp.calls.clone(),
    );
    handler.native = mcp.native;
    if mcp.native {
        let request = protocol::Request {
            state,
            mcp,
            tools: handler,
            caller,
            project,
        };
        return protocol::serve(request, parts, body).await;
    }
    if let (Some(access), Some((tool, arguments))) = (&project, design_call) {
        // Arguments the tool would not take are Node's to word here, as for the writes below.
        if !schema::holds(&tool, &arguments) {
            return forward(mcp.node, parts, body).await;
        }
        let result = design_result(&state, &handler, access, &tool, &arguments).await;
        handler = handler.answered(result);
    }
    if let (Some(access), Some((tool, arguments))) = (project, write_call(&body)) {
        // Without the flag every refusal is Node's: a token without the scope, and arguments the
        // tool would not take, which the writes below trust.
        if caller.token.require(Scope::McpWrite).is_err() || !schema::holds(&tool, &arguments) {
            return forward(mcp.node, parts, body).await;
        }
        let result = if handler.count() {
            let token = caller.token.token_id.clone();
            let call = parts.clone();
            match writes::Outcome::of(state, access, call, token, tool, arguments).await {
                writes::Outcome::Done(value) => tools::json_result(value),
                writes::Outcome::Rejected(..) | writes::Outcome::Forward => {
                    return forward(mcp.node, parts, body).await
                }
                writes::Outcome::Failed(error) => Err(error),
            }
        } else {
            Ok(tools::rate_limited())
        };
        handler = handler.answered(result);
    }
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_sse_keep_alive(None)
        .with_sse_retry(None)
        // Node does not check `Host` here: the Bearer token is what protects the route.
        .disable_allowed_hosts();
    let service = StreamableHttpService::new(
        move || Ok(handler.clone()),
        Arc::new(NeverSessionManager::default()),
        config,
    );
    let request = Request::from_parts(parts, Body::from(body));
    service.handle(request).await.map(Body::new)
}

/// The tool and arguments of a plain `tools/call` of a design tool.
fn design_call(body: &[u8]) -> Option<(String, Map<String, Value>)> {
    let message: Value = serde_json::from_slice(body).ok()?;
    let plain = message.get("jsonrpc")? == "2.0"
        && message.get("method")? == "tools/call"
        && (message.get("id")?.is_string() || message.get("id")?.is_i64());
    let params = message.get("params")?;
    let name = params
        .get("name")?
        .as_str()
        .filter(|name| design::mcp::is_tool(name))?;
    let arguments = params.get("arguments")?.as_object()?;
    plain.then(|| (name.to_owned(), arguments.clone()))
}

/// Scope, the budget of the token, the call and its audit.
async fn design_result(
    state: &AppState,
    tools: &tools::Tools,
    access: &ProjectAccess,
    name: &str,
    arguments: &Map<String, Value>,
) -> Result<CallToolResult, ApiError> {
    let scope = if design::mcp::is_write(name) {
        Scope::McpWrite
    } else {
        Scope::McpRead
    };
    if tools.require(scope).is_err() {
        return Ok(tools::missing_scope(scope));
    }
    // Before a write: over its budget, nothing is written.
    if !tools.count() {
        return Ok(tools::rate_limited());
    }
    let reply = design::mcp::run(state, access, name, arguments).await?;
    tools.audit(name).await?;
    match reply {
        design::mcp::Reply::Refused(code, message) => Ok(tools::refusal(code, &message)),
        design::mcp::Reply::Done { text, audit } => {
            if let Some((action, target, metadata)) = audit {
                tools
                    .audit_change(access, &action, &target, metadata)
                    .await?;
            }
            Ok(tools::text_result(text))
        }
    }
}

/// A write that was refused: Node audits the call before the tool runs.
async fn rejected(
    tools: &tools::Tools,
    name: &str,
    code: Option<&'static str>,
    message: String,
) -> Result<CallToolResult, ApiError> {
    tools.audit(name).await?;
    Ok(match code {
        Some(code) => tools::refusal(code, &message),
        None => tools::failed(message),
    })
}

/// `GET` and `DELETE`, which never reach the transport of Node.
async fn not_allowed(
    State(state): State<AppState>,
    Extension(mcp): Extension<Mcp>,
    request: Request,
) -> Response {
    let (mut parts, _) = request.into_parts();
    let refusal = match Token::from_request_parts(&mut parts, &state).await {
        Ok(_) => {
            let body = serde_json::json!({
                "jsonrpc": "2.0",
                "error": { "code": -32000, "message": "Method not allowed." },
                "id": null,
            });
            (StatusCode::METHOD_NOT_ALLOWED, Json(body)).into_response()
        }
        Err(refused) => refused.into_response(),
    };
    finish(State(mcp.headers), refusal).await
}

/// Hands the request to Node as it came.
async fn forward(node: Router, parts: Parts, body: Bytes) -> Response {
    let request = Request::from_parts(parts, Body::from(body));
    match node.oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    }
}

/// The tool and arguments of a `tools/call` of a write served here.
fn write_call(body: &[u8]) -> Option<(String, Map<String, Value>)> {
    let message: Value = serde_json::from_slice(body).ok()?;
    let params = message.get("params")?;
    let name = params
        .get("name")?
        .as_str()
        .filter(|n| writes::is_tool(n))?;
    let arguments = params.get("arguments")?.as_object()?;
    Some((name.to_owned(), arguments.clone()))
}

/// The user behind a personal token, in its organization.
#[derive(Clone)]
struct Caller {
    token: Token,
    user_id: String,
    role: OrgRole,
}

/// The checks of Node before its MCP server sees the request, in its order.
async fn caller(
    state: &AppState,
    parts: &mut axum::http::request::Parts,
) -> Result<Caller, Response> {
    let token = Token::from_request_parts(parts, state)
        .await
        .map_err(IntoResponse::into_response)?;
    if let Some(refusal) = BearerAuth::from_ref(state).refused_origin(&parts.headers) {
        return Err(refusal);
    }
    let Some(user_id) = token
        .user_id
        .clone()
        .filter(|_| token.kind == TokenKind::Personal)
    else {
        let body = serde_json::json!({ "error": "ci_tokens_cannot_use_mcp" });
        return Err((StatusCode::FORBIDDEN, Json(body)).into_response());
    };
    let role: Option<String> = sqlx::query_scalar(
        r#"SELECT "role" FROM "member" WHERE "organizationId" = $1 AND "userId" = $2"#,
    )
    .bind(&token.org_id)
    .bind(&user_id)
    .fetch_optional(state.pool())
    .await
    .map_err(|error| ApiError::from(error).into_response())?;
    let role = match role.as_deref() {
        Some("owner") => OrgRole::Owner,
        Some("admin") => OrgRole::Admin,
        Some(_) => OrgRole::Member,
        None => return Err(StatusCode::NOT_FOUND.into_response()),
    };
    Ok(Caller {
        token,
        user_id,
        role,
    })
}

/// The project of the path, if it is of the token's organization and the user can see it. Anything
/// else is the same empty 404.
async fn project_of(
    state: &AppState,
    caller: &Caller,
    graph_project_id: &str,
) -> Result<ProjectAccess, Response> {
    let failed = |error: sqlx::Error| ApiError::from(error).into_response();
    let hidden = || StatusCode::NOT_FOUND.into_response();
    let found: Option<(String, String)> =
        sqlx::query_as("SELECT org_id, project_id::text FROM resolve_graph_project($1)")
            .bind(graph_project_id)
            .fetch_optional(state.pool())
            .await
            .map_err(failed)?;
    let token = &caller.token;
    let (_, project_id) = found
        .filter(|(org_id, project_id)| {
            *org_id == token.org_id
                && token
                    .project_ids
                    .as_ref()
                    .is_none_or(|ids| ids.contains(project_id))
        })
        .ok_or_else(hidden)?;
    let role = if caller.role.is_admin() {
        Some(ProjectRole::Admin)
    } else {
        let mut tx = state
            .tenant(&token.org_id)
            .await
            .map_err(IntoResponse::into_response)?;
        let role: Option<String> = sqlx::query_scalar(
            "SELECT role::text FROM project_members WHERE project_id = $1::uuid AND user_id = $2",
        )
        .bind(&project_id)
        .bind(&caller.user_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(failed)?;
        role.as_deref().and_then(ProjectRole::parse)
    };
    Ok(ProjectAccess {
        user_id: caller.user_id.clone(),
        org_id: token.org_id.clone(),
        org_role: caller.role,
        project_id,
        graph_project_id: graph_project_id.to_owned(),
        role: role.ok_or_else(hidden)?,
    })
}

/// The headers the transport of Node takes a message with.
fn accepted_headers(headers: &HeaderMap) -> bool {
    let text = |name: header::HeaderName| headers.get(name).and_then(|value| value.to_str().ok());
    let accept = text(header::ACCEPT).unwrap_or_default();
    let json = text(header::CONTENT_TYPE).is_some_and(|value| {
        let essence = value.split(';').next().unwrap_or_default();
        essence.trim().eq_ignore_ascii_case("application/json")
    });
    let version = headers
        .get("mcp-protocol-version")
        .is_none_or(|value| PROTOCOL_VERSIONS.iter().any(|known| value == known));
    let accepts = ["application/json", "text/event-stream"]
        .iter()
        .all(|kind| accept.contains(kind));
    json && version && accepts
}

/// Whether this is one plain `tools/call` of a tool served here. Any doubt is Node's.
fn is_own_call(headers: &HeaderMap, body: &[u8], of_project: bool) -> bool {
    if !accepted_headers(headers) {
        return false;
    }
    let Ok(Value::Object(message)) = serde_json::from_slice(body) else {
        return false;
    };
    let only = |object: &serde_json::Map<String, Value>, keys: &[&str]| {
        object.keys().all(|key| keys.contains(&key.as_str()))
    };
    let Some(Value::Object(params)) = message.get("params") else {
        return false;
    };
    only(&message, &["jsonrpc", "id", "method", "params"])
        && message.get("jsonrpc").is_some_and(|v| v == "2.0")
        && message
            .get("id")
            .is_some_and(|id| id.is_string() || id.is_i64())
        && message.get("method").is_some_and(|v| v == "tools/call")
        && only(params, &["name", "arguments", "_meta"])
        && params.get("arguments").is_none_or(Value::is_object)
        && params
            .get("name")
            .and_then(Value::as_str)
            .is_some_and(|name| {
                let arguments = params.get("arguments").and_then(Value::as_object);
                if of_project {
                    reads::parse(name, arguments, false).is_some()
                        || arguments.is_some() && writes::is_tool(name)
                } else {
                    name == tools::LIST_PROJECTS
                }
            })
        && params.get("_meta").is_none_or(|meta| {
            meta.as_object().is_some_and(|meta| {
                only(meta, &["progressToken"])
                    && meta
                        .values()
                        .all(|token| token.is_string() || token.is_i64())
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_call_of_an_owned_tool_is_taken() {
        let mut headers = HeaderMap::new();
        let accept = "application/json, text/event-stream";
        headers.insert(header::ACCEPT, accept.parse().unwrap());
        headers.insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
        let taken = |body: &str| is_own_call(&headers, body.as_bytes(), false);
        let call =
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_projects"}}"#;
        assert!(taken(call));
        for other in [
            format!("[{call}]"),
            call.replace("list_projects", "get_project"),
            call.replace("tools/call", "tools/list"),
            call.replace(r#""id":1,"#, ""),
            call.replace(r#""id":1,"#, r#""id":1.5,"#),
            call.replace("2.0", "1.0"),
            call.replace(r#"s"}"#, r#"s","task":{}}"#),
            call.replace(r#"s"}"#, r#"s","arguments":null}"#),
            call.replace(r#"s"}"#, r#"s","_meta":{"other":1}}"#),
            "not json".to_owned(),
        ] {
            assert!(!taken(&other), "{other}");
        }
        headers.insert("mcp-protocol-version", "2026-07-28".parse().unwrap());
        assert!(!is_own_call(&headers, call.as_bytes(), false));
        headers.remove("mcp-protocol-version");
        let of_project = |params: &str| {
            let body =
                format!(r#"{{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{params}}}"#);
            is_own_call(&headers, body.as_bytes(), true)
        };
        assert!(of_project(
            r#"{"name":"get_node","arguments":{"id":"PRD-001"}}"#
        ));
        for refused_or_not_ported in [
            r#"{"name":"get_node","arguments":{"id":"nope"}}"#,
            r#"{"name":"get_node"}"#,
            r#"{"name":"search_nodes","arguments":{"query":"a","limit":0}}"#,
            r#"{"name":"list_work_orders","arguments":{"status":null}}"#,
            r#"{"name":"list_projects","arguments":{}}"#,
            r#"{"name":"claim_work_order"}"#,
        ] {
            assert!(
                !of_project(refused_or_not_ported),
                "{refused_or_not_ported}"
            );
        }
    }
}
