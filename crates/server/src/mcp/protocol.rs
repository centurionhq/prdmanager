//! With `PRDM_GATEWAY_ROUTES=1`: every `POST /mcp` of an authenticated token, as the transport and the
//! server of the SDK of Node answer it (`mcp-remote.ts`), what it refuses included.

use axum::{
    body::Bytes,
    http::{header, request::Parts, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use rmcp::model::CallToolResult;
use serde_json::{json, Map, Value};

use super::{forward, native, schema, tools, Caller, Mcp, PROTOCOL_VERSIONS};
use crate::{
    auth::{ProjectAccess, Scope},
    design,
    error::ApiError,
    state::AppState,
    writes,
};

/// `SUPPORTED_PROTOCOL_VERSIONS` of the SDK.
const VERSIONS: &str = "2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05, 2024-10-07";
const MAX_BATCH: usize = 100;

/// Whose request this is.
pub(super) struct Request {
    pub state: AppState,
    pub mcp: Mcp,
    pub tools: tools::Tools,
    pub caller: Caller,
    pub project: Option<ProjectAccess>,
}

/// What a call of a tool became.
pub(super) enum Called {
    Result(CallToolResult),
    /// A JSON-RPC error: something failed here.
    Failed(ApiError),
    /// Only Node can do it; nothing was written.
    Forward,
}

/// An error of the transport, before any message is looked at.
fn refused(status: StatusCode, code: i32, message: &str) -> Response {
    let body =
        json!({ "jsonrpc": "2.0", "error": { "code": code, "message": message }, "id": null });
    let headers = [(header::CONTENT_TYPE, "application/json")];
    (status, headers, body.to_string()).into_response()
}

fn headers_refused(headers: &HeaderMap) -> Option<Response> {
    let text = |name: header::HeaderName| headers.get(name).and_then(|value| value.to_str().ok());
    let accept = text(header::ACCEPT).unwrap_or_default();
    if !accept.contains("application/json") || !accept.contains("text/event-stream") {
        let message =
            "Not Acceptable: Client must accept both application/json and text/event-stream";
        return Some(refused(StatusCode::NOT_ACCEPTABLE, -32000, message));
    }
    None
}

/// The body as JSON, as Fastify parses it before the transport sees it.
fn parsed(headers: &HeaderMap, body: &[u8]) -> Result<Value, Response> {
    let kind = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok());
    let essence = kind
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default();
    let unparsed = |cause: &str| ApiError::internal(cause).into_response();
    match essence.trim().to_ascii_lowercase().as_str() {
        "application/json" => {
            serde_json::from_slice(body).map_err(|_| unparsed("invalid JSON body"))
        }
        "text/plain" => Ok(Value::Null),
        "" if body.is_empty() => Ok(Value::Null),
        _ => Err(unparsed("unsupported media type")),
    }
}

/// `JSONRPCMessageSchema`: a request, a notification or a response, with nothing else.
fn is_message(message: &Value) -> bool {
    let Some(message) = message.as_object() else {
        return false;
    };
    let only = |keys: &[&str]| message.keys().all(|key| keys.contains(&key.as_str()));
    let id = message.get("id").map(|id| id.is_string() || id.is_i64());
    if message.get("jsonrpc").is_none_or(|v| v != "2.0") {
        return false;
    }
    if let Some(method) = message.get("method") {
        return method.is_string()
            && only(&["jsonrpc", "id", "method", "params"])
            && id != Some(false)
            && message.get("params").is_none_or(Value::is_object);
    }
    let result = message.get("result").is_some_and(Value::is_object);
    let error = message
        .get("error")
        .is_some_and(|error| error["code"].is_i64() && error["message"].is_string());
    (result && id == Some(true) && only(&["jsonrpc", "id", "result"]))
        || (error && id != Some(false) && only(&["jsonrpc", "id", "error"]))
}

fn event(mut message: Value, id: &Value) -> String {
    message["jsonrpc"] = "2.0".into();
    message["id"] = id.clone();
    format!("event: message\ndata: {message}\n\n")
}

pub(super) async fn serve(request: Request, parts: Parts, body: Bytes) -> Response {
    // Fastify parses first: what it cannot parse never reaches the transport.
    let raw = match parsed(&parts.headers, &body) {
        Ok(raw) => raw,
        Err(refusal) => return refusal,
    };
    if let Some(refusal) = headers_refused(&parts.headers) {
        return refusal;
    }
    let essence = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok());
    if !essence.is_some_and(|v| {
        v.split(';')
            .next()
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("application/json"))
    }) {
        let message = "Unsupported Media Type: Content-Type must be application/json";
        return refused(StatusCode::UNSUPPORTED_MEDIA_TYPE, -32000, message);
    }
    let messages = match raw {
        Value::Array(messages) if messages.len() > MAX_BATCH => {
            let message = format!("Invalid Request: Batch must not exceed {MAX_BATCH} messages");
            return refused(StatusCode::BAD_REQUEST, -32600, &message);
        }
        Value::Array(messages) => messages,
        message => vec![message],
    };
    if !messages.iter().all(is_message) {
        let message = "Parse error: Invalid JSON-RPC message";
        return refused(StatusCode::BAD_REQUEST, -32700, message);
    }
    let initializes = messages
        .iter()
        .any(|m| m["method"] == "initialize" && m.get("id").is_some());
    if initializes && messages.len() > 1 {
        let message = "Invalid Request: Only one initialization request is allowed";
        return refused(StatusCode::BAD_REQUEST, -32600, message);
    }
    let version = parts.headers.get("mcp-protocol-version");
    if let Some(version) = version.filter(|_| !initializes) {
        let known = PROTOCOL_VERSIONS.iter().any(|k| version == k) || version == "2024-10-07";
        if !known {
            let version = String::from_utf8_lossy(version.as_bytes());
            let message = format!("Bad Request: Unsupported protocol version: {version} (supported versions: {VERSIONS})");
            return refused(StatusCode::BAD_REQUEST, -32000, &message);
        }
    }
    let requests: Vec<&Value> = messages
        .iter()
        .filter(|m| m.get("method").is_some() && m.get("id").is_some())
        .collect();
    if requests.is_empty() {
        return StatusCode::ACCEPTED.into_response();
    }
    let alone = messages.len() == 1;
    let mut events = String::new();
    for message in requests {
        let method = message["method"].as_str().unwrap_or_default();
        let empty = Map::new();
        let params = message["params"].as_object().unwrap_or(&empty);
        let answer = if method == "tools/call" {
            match request.call(&parts, params).await {
                Called::Result(result) => match serde_json::to_value(result) {
                    Ok(mut result) => {
                        // The SDK of Node has no `resultType`.
                        if let Some(result) = result.as_object_mut() {
                            result.remove("resultType");
                        }
                        json!({ "result": result })
                    }
                    Err(error) => native::failure(-32603, ApiError::internal(error).message()),
                },
                Called::Failed(error) => native::failure(-32603, error.message()),
                Called::Forward if alone => {
                    return forward(request.mcp.node.clone(), parts, body).await
                }
                // Forwarding a batch would apply twice what was already done here.
                Called::Forward => native::failure(-32603, "send this call on its own"),
            }
        } else {
            let project = request.project.as_ref();
            native::answer(&request.state, &request.tools, project, method, params).await
        };
        events.push_str(&event(answer, &message["id"]));
    }
    let headers = [
        (header::CONTENT_TYPE, "text/event-stream"),
        (header::CACHE_CONTROL, "no-cache"),
    ];
    (headers, events).into_response()
}

impl Request {
    /// `CallToolRequestSchema`'s handler: the tool, its arguments, then `instrumentMcpCalls`.
    async fn call(&self, parts: &Parts, params: &Map<String, Value>) -> Called {
        let Some(name) = params.get("name").and_then(Value::as_str) else {
            return Called::Result(tools::failed(
                "MCP error -32602: Invalid tools/call request".to_owned(),
            ));
        };
        let served = &native::SHARED[if self.project.is_some() {
            "project"
        } else {
            "bare"
        }];
        let known = served["tools/list"]["tools"]
            .as_array()
            .and_then(|tools| tools.iter().find(|tool| tool["name"] == name));
        let Some(known) = known else {
            let message = format!("MCP error -32602: Tool {name} not found");
            return Called::Result(tools::failed(message));
        };
        let empty = Map::new();
        let arguments = params
            .get("arguments")
            .and_then(Value::as_object)
            .unwrap_or(&empty);
        if let Some(issues) = schema::check(name, &known["inputSchema"], arguments) {
            let message = format!("MCP error -32602: Input validation error: Invalid arguments for tool {name}: {issues}");
            return Called::Result(tools::failed(message));
        }
        let failed = |result: Result<CallToolResult, ApiError>| match result {
            Ok(result) => Called::Result(result),
            Err(error) => Called::Failed(error),
        };
        let Some(access) = &self.project else {
            return failed(self.tools.run(name, Some(arguments)).await);
        };
        if design::mcp::is_tool(name) {
            if !self.mcp.design {
                return Called::Forward;
            }
            return match super::design_result(&self.state, &self.tools, access, name, arguments)
                .await
            {
                Ok(Some(result)) => Called::Result(result),
                Ok(None) => Called::Forward,
                Err(error) => Called::Failed(error),
            };
        }
        if !writes::is_tool(name) {
            return failed(self.tools.run(name, Some(arguments)).await);
        }
        if self.tools.require(Scope::McpWrite).is_err() {
            return Called::Result(tools::missing_scope(Scope::McpWrite));
        }
        if !self.tools.count() {
            return Called::Result(tools::rate_limited());
        }
        let outcome = writes::Outcome::of(
            self.state.clone(),
            access.clone(),
            parts.clone(),
            self.caller.token.token_id.clone(),
            name.to_owned(),
            arguments.clone(),
        )
        .await;
        match outcome {
            writes::Outcome::Done(value) => failed(tools::json_result(value)),
            writes::Outcome::Rejected(code, message) => {
                failed(super::rejected(&self.tools, name, code, message).await)
            }
            writes::Outcome::Forward => Called::Forward,
            writes::Outcome::Failed(error) => Called::Failed(error),
        }
    }
}
