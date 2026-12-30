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
use serde_json::{json, Value};

use super::{Caller, Calls};
use crate::{auth::Scope, error::ApiError, state::AppState};

pub(super) const OWNED: [&str; 1] = ["list_projects"];
/// `DEFAULT_MCP_TOOL_RATE_LIMIT_PER_MINUTE`.
const CALLS_PER_WINDOW: u32 = 120;
const WINDOW: Duration = Duration::from_secs(60);

/// One request's server.
#[derive(Clone)]
pub(super) struct Tools {
    state: AppState,
    caller: Caller,
    calls: Calls,
}

impl Tools {
    pub(super) fn new(state: AppState, caller: Caller, calls: Calls) -> Self {
        Self {
            state,
            caller,
            calls,
        }
    }

    async fn audit(&self, tool: &str) -> Result<(), ApiError> {
        let token = &self.caller.token;
        let mut tx = self.state.tenant(&token.org_id).await?;
        sqlx::query(
            "INSERT INTO audit_log (org_id, actor_type, actor_id, action, target, metadata)
             VALUES ($1, 'token', $2, 'mcp.tool_call', $3, $4)",
        )
        .bind(&token.org_id)
        .bind(&token.token_id)
        .bind(tool)
        .bind(json!({ "tool": tool }))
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

    async fn run(&self, tool: &str) -> Result<CallToolResult, ApiError> {
        if self.caller.token.require(Scope::McpRead).is_err() {
            let message = "this token does not carry the mcp:read scope";
            return Ok(refusal("missing_scope", message));
        }
        let allowed = self
            .calls
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .count(
                self.caller.token.token_id.clone(),
                Instant::now(),
                CALLS_PER_WINDOW,
                WINDOW,
            );
        if !allowed {
            let message = "too many tool calls for this token";
            return Ok(refusal("rate_limited", message));
        }
        self.audit(tool).await?;
        let data = self.list_projects().await?;
        let text = serde_json::to_string_pretty(&data).map_err(ApiError::internal)?;
        let mut result = CallToolResult::success(vec![ContentBlock::text(text)]);
        result.structured_content = Some(data);
        result.is_error = None;
        Ok(result)
    }
}

fn refusal(error: &str, message: &str) -> CallToolResult {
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
        let result = self.run(&request.name).await;
        result
            .map(Into::into)
            // The cause is already in the log.
            .map_err(|error| ErrorData::internal_error(error.message().to_owned(), None))
    }
}
