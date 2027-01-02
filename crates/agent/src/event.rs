//! What the browser reads from the stream of a turn (`AgentLoopEvent`), in the JSON shape of Node.

use serde::Serialize;
use serde_json::Value;

use crate::{llm::CallRecord, message::ToolCall};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FinishReason {
    Stop,
    MaxIterations,
    TokenBudgetExceeded,
    Aborted,
    Interrupted,
    Error,
    Truncated,
    /// A cut answer, and the retry was cut too.
    TruncatedTwice,
    AwaitingUser,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    MessageStart,
    Token {
        text: String,
    },
    /// The model began to write a call; `tool_call` with the same `id` follows once it is whole.
    ToolCallStart {
        id: String,
        name: String,
    },
    ToolCall {
        tool_call: ToolCall,
    },
    ToolResult {
        tool_call: ToolCall,
        result_json: String,
        ok: bool,
        /// Queued behind a terminal tool and never run: not a failure.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        skipped: bool,
    },
    Usage {
        prompt_tokens: u64,
        completion_tokens: u64,
        total_tokens: u64,
        #[serde(flatten)]
        call: CallRecord,
    },
    /// The volume of the reasoning, never its text.
    Reasoning {
        chars: u64,
    },
    Done {
        finish_reason: FinishReason,
    },
    Heartbeat {
        elapsed_ms: u64,
    },
    Error {
        code: &'static str,
        message: String,
    },
    /// A route's own event (`card`, `proposal`, …): an object with its `type`.
    #[serde(untagged)]
    Custom(Value),
}

/// One event as server-sent events carry it.
#[must_use]
pub fn sse_frame(event: &Event) -> String {
    let data = serde_json::to_value(event).unwrap_or_default();
    let name = data["type"].as_str().unwrap_or("message");
    format!("event: {name}\ndata: {data}\n\n")
}
