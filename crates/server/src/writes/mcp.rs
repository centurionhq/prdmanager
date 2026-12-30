//! The write tools of the remote MCP (`tools-remote.ts`), on the same code as the routes of the app.
//! Whatever Node would refuse, or only Node can do, is rolled back and left to it, which answers and
//! audits the call as ever.

use axum::{body::Bytes, http::request::Parts};
use serde_json::{Map, Value};
use uuid::Uuid;

use super::{authoring, feedback, work_orders, Call, McpCall, Stop};
use crate::{auth::ProjectAccess, error::ApiError, state::AppState};

/// The tools served here.
const TOOLS: [&str; 13] = [
    "claim_work_order",
    "complete_work_order",
    "archive_work_order",
    "generate_work_orders",
    "add_blueprint_task",
    "submit_feedback",
    "close_feedback",
    "dismiss_feedback",
    "link_feedback",
    "create_document",
    "update_document",
    "publish_document",
    "sync_impacts_paths",
];

pub(crate) fn is_tool(name: &str) -> bool {
    TOOLS.contains(&name)
}

/// What became of a call.
pub(crate) enum Outcome {
    Done(Value),
    /// Nothing was written: Node takes the request as it came.
    Forward,
    /// The write may have happened: never forwarded.
    Failed(ApiError),
}

impl Outcome {
    /// Runs one of the tools for a token that has `mcp:write`. In its own task: a client that goes
    /// away does not stop a write half way.
    pub(crate) async fn of(
        state: AppState,
        access: ProjectAccess,
        parts: Parts,
        token_id: String,
        tool: String,
        arguments: Map<String, Value>,
    ) -> Self {
        let task = async move { run(state, access, parts, token_id, &tool, arguments).await };
        match tokio::spawn(task).await {
            Ok(Ok(value)) => Self::Done(value),
            Ok(Err(Stop::Node | Stop::Refuse(_))) => Self::Forward,
            Ok(Err(Stop::Failed(error))) => Self::Failed(error),
            Err(error) => Self::Failed(ApiError::internal(error)),
        }
    }
}

async fn run(
    state: AppState,
    access: ProjectAccess,
    parts: Parts,
    token_id: String,
    tool: &str,
    arguments: Map<String, Value>,
) -> Result<Value, Stop> {
    let tool = TOOLS
        .into_iter()
        .find(|known| *known == tool)
        .ok_or(Stop::Node)?;
    let project = Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?;
    let handle: Option<String> =
        sqlx::query_scalar("SELECT handle FROM user_profile WHERE user_id = $1")
            .bind(&access.user_id)
            .fetch_optional(state.pool())
            .await?;
    let actor = format!("dev:{}", handle.unwrap_or_default());

    let (id, body) = input(tool, &actor, &arguments)?;
    let call = Call {
        state,
        access,
        project,
        parts,
        body,
        id,
        mcp: Some(McpCall {
            tool,
            token_id,
            actor,
        }),
    };
    // The routes of the app wrap their answer in `result`; a tool answers it bare.
    let bare = |mut answer: Value| answer["result"].take();
    Ok(match tool {
        "claim_work_order" => bare(work_orders::claim(&call).await?),
        "complete_work_order" => bare(work_orders::complete(&call).await?),
        "archive_work_order" => bare(work_orders::archive(&call).await?),
        "close_feedback" => bare(feedback::close(&call).await?),
        "dismiss_feedback" => feedback::dismiss(&call).await?,
        "link_feedback" => feedback::link(&call).await?,
        "submit_feedback" => feedback::submit(&call).await?,
        "generate_work_orders" => work_orders::generate_tool(&call).await?,
        "add_blueprint_task" => work_orders::add_task(&call).await?,
        "create_document" => authoring::create(&call).await?,
        "update_document" => authoring::update(&call).await?,
        "publish_document" => authoring::publish_document(&call).await?,
        "sync_impacts_paths" => authoring::sync_impacts_paths(&call).await?,
        _ => return Err(Stop::Node),
    })
}

/// The argument that names the document of the call, and the body the route would have had.
fn input(tool: &str, actor: &str, arguments: &Map<String, Value>) -> Result<(String, Bytes), Stop> {
    let text = |name: &str| arguments.get(name).and_then(Value::as_str);
    let id_of = |name: &str| {
        text(name)
            .filter(|id| super::documents::is_doc_id(id))
            .map(str::to_owned)
            .ok_or(Stop::Node)
    };
    let pick = |names: &[(&str, &str)]| {
        let fields: Map<String, Value> = names
            .iter()
            .filter_map(|(from, to)| Some(((*to).to_owned(), arguments.get(*from)?.clone())))
            .collect();
        Bytes::from(Value::Object(fields).to_string())
    };
    Ok(match tool {
        "claim_work_order" => {
            let assignee = text("assignee").ok_or(Stop::Node)?;
            if assignee != actor && !is_agent(assignee) {
                return Err(Stop::Node);
            }
            (id_of("id")?, pick(&[("assignee", "assignee")]))
        }
        "complete_work_order" => (id_of("id")?, pick(&[("commit_sha", "commitSha")])),
        "archive_work_order" => (
            id_of("id")?,
            pick(&[("category", "category"), ("reason", "reason")]),
        ),
        "close_feedback" => (
            id_of("id")?,
            pick(&[("reason", "reason"), ("resolved_by", "resolvedBy")]),
        ),
        "dismiss_feedback" => (id_of("id")?, pick(&[("reason", "reason")])),
        "link_feedback" => (
            id_of("id")?,
            pick(&[("informs", "informs"), ("root", "root")]),
        ),
        "generate_work_orders" => (id_of("blueprint_id")?, Bytes::new()),
        "add_blueprint_task" => (id_of("blueprint_id")?, pick(&[("task", "task")])),
        "create_document" => (
            String::new(),
            pick(&[
                ("kind", "kind"),
                ("title", "title"),
                ("fields", "fields"),
                ("body", "body"),
            ]),
        ),
        "update_document" => (
            id_of("id")?,
            pick(&[("fields", "fields"), ("body", "body"), ("title", "title")]),
        ),
        "publish_document" => (
            id_of("id")?,
            pick(&[("version_id", "versionId"), ("content_hash", "contentHash")]),
        ),
        "sync_impacts_paths" => (
            id_of("blueprint_id")?,
            pick(&[
                ("expectedSuggestion", "expectedSuggestion"),
                ("expectedRemovals", "expectedRemovals"),
                ("reason", "reason"),
            ]),
        ),
        _ => (
            String::new(),
            pick(&[
                ("text", "text"),
                ("source", "source"),
                ("customer", "customer"),
                ("title", "title"),
            ]),
        ),
    })
}

/// `AGENT_ACTOR_PATTERN`, within the 64 of `ACTOR_PATTERN`.
fn is_agent(actor: &str) -> bool {
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    actor.strip_prefix("agent:").is_some_and(|name| {
        name.len() <= 64
            && name.starts_with(plain)
            && name.ends_with(plain)
            && name.chars().all(|c| plain(c) || c == '-')
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_agent_name_of_the_mcp_is_taken() {
        for actor in ["agent:a", "agent:rsi-loop", "agent:a1"] {
            assert!(is_agent(actor), "{actor}");
        }
        for actor in [
            "agent:",
            "agent:-a",
            "agent:a-",
            "agent:A",
            "agent:a.b",
            "dev:a",
        ] {
            assert!(!is_agent(actor), "{actor}");
        }
    }
}
