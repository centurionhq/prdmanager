//! The tools served here. Each call asks for its scope, counts against its token's budget and is
//! audited before it runs (`instrumentMcpCalls` in Node).

use std::{
    sync::PoisonError,
    time::{Duration, Instant},
};

use rmcp::{
    model::{CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock},
    service::RequestContext,
    ErrorData, RoleServer, ServerHandler,
};
use serde_json::{json, Map, Value};

use super::{reads, Caller, Calls};
use crate::{
    auth::{ProjectAccess, Scope},
    error::ApiError,
    state::AppState,
};

pub(super) const LIST_PROJECTS: &str = "list_projects";
/// `DEFAULT_MCP_TOOL_RATE_LIMIT_PER_MINUTE`.
const CALLS_PER_WINDOW: u32 = 120;
const WINDOW: Duration = Duration::from_secs(60);

/// One request's server.
#[derive(Clone)]
pub(super) struct Tools {
    state: AppState,
    caller: Caller,
    /// The project of `/mcp/{id}`; `None` on `/mcp`.
    project: Option<ProjectAccess>,
    calls: Calls,
    /// `PRDM_GATEWAY_ROUTES`: the reads that were left to Node are served too.
    pub(super) native: bool,
    /// What a write tool already answered: it runs before the server sees the request.
    written: Option<Result<CallToolResult, ApiError>>,
}

impl Tools {
    pub(super) fn new(
        state: AppState,
        caller: Caller,
        project: Option<ProjectAccess>,
        calls: Calls,
    ) -> Self {
        Self {
            state,
            caller,
            project,
            calls,
            native: false,
            written: None,
        }
    }

    pub(super) fn answered(mut self, result: Result<CallToolResult, ApiError>) -> Self {
        self.written = Some(result);
        self
    }

    /// Counts a call of this token; `false` over its budget of the minute.
    pub(super) fn count(&self) -> bool {
        self.calls
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .count(
                self.caller.token.token_id.clone(),
                Instant::now(),
                CALLS_PER_WINDOW,
                WINDOW,
            )
    }

    pub(super) fn require(&self, scope: Scope) -> Result<(), ApiError> {
        self.caller.token.require(scope)
    }

    pub(super) async fn audit(&self, tool: &str) -> Result<(), ApiError> {
        let token = &self.caller.token;
        let mut tx = self.state.tenant(&token.org_id).await?;
        sqlx::query(
            "INSERT INTO audit_log (org_id, actor_type, actor_id, action, target, metadata, project_id)
             VALUES ($1, 'token', $2, 'mcp.tool_call', $3, $4, $5::uuid)",
        )
        .bind(&token.org_id)
        .bind(&token.token_id)
        .bind(tool)
        .bind(json!({ "tool": tool }))
        .bind(self.project.as_ref().map(|project| &project.project_id))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// The entry a write leaves about what it changed, in the name of the person.
    pub(super) async fn audit_change(
        &self,
        access: &ProjectAccess,
        action: &str,
        target: &str,
        metadata: Value,
    ) -> Result<(), ApiError> {
        let mut tx = self.state.tenant(&access.org_id).await?;
        sqlx::query(
            "INSERT INTO audit_log (org_id, actor_type, actor_id, action, target, metadata, project_id)
             VALUES ($1, 'user', $2, $3, $4, $5, $6::uuid)",
        )
        .bind(&access.org_id)
        .bind(&access.user_id)
        .bind(action)
        .bind(target)
        .bind(metadata)
        .bind(&access.project_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Every project of the organization for its owners and admins, else those the user is a member of;
    /// of those, only the token's `project_ids` if it has them.
    async fn list_projects(&self) -> Result<Value, ApiError> {
        let token = &self.caller.token;
        let mut tx = self.state.tenant(&token.org_id).await?;
        let rows: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT graph_project_id, name, slug FROM projects
             WHERE org_id = $1
               AND ($2 OR id IN (SELECT project_id FROM project_members WHERE user_id = $3))
               AND ($4::text[] IS NULL OR id::text = ANY($4))",
        )
        .bind(&token.org_id)
        .bind(self.caller.role.is_admin())
        .bind(&self.caller.user_id)
        .bind(&token.project_ids)
        .fetch_all(&mut *tx)
        .await?;
        let projects: Vec<Value> = rows
            .into_iter()
            .map(|(id, name, slug)| json!({ "id": id, "name": name, "slug": slug }))
            .collect();
        Ok(json!({ "projects": projects }))
    }

    pub(super) async fn run(
        &self,
        tool: &str,
        arguments: Option<&Map<String, Value>>,
    ) -> Result<CallToolResult, ApiError> {
        if self.caller.token.require(Scope::McpRead).is_err() {
            return Ok(missing_scope(Scope::McpRead));
        }
        if !self.count() {
            return Ok(rate_limited());
        }
        self.audit(tool).await?;
        let Some(project) = &self.project else {
            return json_result(self.list_projects().await?);
        };
        let read = reads::parse(tool, arguments, self.native)
            .ok_or_else(|| ApiError::internal("a call was taken that does not parse"))?;
        reads::run(&self.state, project, read).await
    }
}

/// `jsonResult`: the data as pretty text and as structured content.
pub(super) fn json_result(data: Value) -> Result<CallToolResult, ApiError> {
    let text = serde_json::to_string_pretty(&data).map_err(ApiError::internal)?;
    let mut result = text_result(text);
    result.structured_content = Some(data);
    Ok(result)
}

pub(super) fn text_result(text: String) -> CallToolResult {
    let mut result = CallToolResult::success(vec![ContentBlock::text(text)]);
    result.is_error = None;
    result
}

pub(super) fn rate_limited() -> CallToolResult {
    refusal("rate_limited", "too many tool calls for this token")
}

/// `errorResult`.
pub(super) fn failed(message: String) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(message)])
}

pub(super) fn missing_scope(scope: Scope) -> CallToolResult {
    let message = format!("this token does not carry the {} scope", scope.as_str());
    refusal("missing_scope", &message)
}

/// `toolErrorResult`.
pub(super) fn refusal(error: &str, message: &str) -> CallToolResult {
    let data = json!({ "error": error, "message": message });
    let mut result = CallToolResult::error(vec![ContentBlock::text(data.to_string())]);
    result.structured_content = Some(data);
    result
}

impl ServerHandler for Tools {
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let result = match &self.written {
            Some(written) => written.clone(),
            None => self.run(&request.name, request.arguments.as_ref()).await,
        };
        result
            .map(Into::into)
            // The cause is already in the log.
            .map_err(|error| ErrorData::internal_error(error.message().to_owned(), None))
    }
}
