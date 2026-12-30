//! The dispatch of a tool call (`executeAgentTool`). A tool's own schema and permission checks are its
//! implementer's: it answers them with a [`ToolError`].

use std::{future::Future, panic::AssertUnwindSafe};

use futures_util::FutureExt;
use serde_json::{json, Value};

use crate::{message::ToolDefinition, surrogates::parse_js};

pub const DEFAULT_MAX_OUTPUT_BYTES: usize = 20 * 1024;

#[derive(Clone, Debug)]
pub struct ToolSpec {
    pub definition: ToolDefinition,
    /// Creates or changes something: what was written gets verified.
    pub writes: bool,
    /// A successful call ends the turn with `awaiting_user`.
    pub terminal: bool,
    pub max_output_bytes: usize,
}

/// What the model is told went wrong: never anything internal nor the values it sent.
#[derive(Clone, Debug)]
pub struct ToolError {
    pub code: String,
    pub message: String,
}

impl ToolError {
    #[must_use]
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

/// The tools of one turn, bound to whoever asks. They run one at a time.
pub trait Tools: Send + Sync {
    /// In the order the model is told about them.
    fn specs(&self) -> &[ToolSpec];

    /// Runs `name`, one of [`Tools::specs`], with arguments that are JSON but not yet checked.
    fn run(
        &self,
        name: &str,
        arguments: Value,
    ) -> impl Future<Output = Result<Value, ToolError>> + Send;
}

#[derive(Clone, Debug)]
pub struct Dispatched {
    /// The tool's output or `{"error": {code, message}}`.
    pub result_json: String,
    pub ok: bool,
    pub terminal: bool,
}

fn refused(code: &str, message: &str) -> Dispatched {
    Dispatched {
        result_json: json!({"error": {"code": code, "message": message}}).to_string(),
        ok: false,
        terminal: false,
    }
}

fn truncate(json: String, max: usize) -> String {
    if json.len() <= max {
        return json;
    }
    let kept = String::from_utf8_lossy(&json.as_bytes()[..max]);
    format!("{kept}\n… [truncated: output exceeded {max} bytes; call the tool again with narrower arguments, such as sections or page for read_document]")
}

/// Never fails: one bad call does not abort a turn, not even one that panics.
pub async fn dispatch<T: Tools>(tools: &T, name: &str, arguments_json: &str) -> Dispatched {
    let Some(spec) = tools.specs().iter().find(|s| s.definition.name == name) else {
        return refused("unknown_tool", &format!("no such tool: {name}"));
    };
    let arguments = if arguments_json.trim().is_empty() {
        Some(json!({}))
    } else {
        parse_js(arguments_json)
    };
    let Some(arguments) = arguments else {
        return refused("invalid_arguments", "tool arguments were not valid JSON");
    };
    // Built inside the block, so a panic before the first poll is caught too.
    let running = AssertUnwindSafe(async { tools.run(name, arguments).await }).catch_unwind();
    let Ok(outcome) = running.await else {
        tracing::error!(tool = spec.definition.name, "an agent tool panicked");
        return refused("tool_error", "the tool failed unexpectedly");
    };
    match outcome {
        Ok(output) => Dispatched {
            result_json: truncate(output.to_string(), spec.max_output_bytes),
            ok: true,
            terminal: spec.terminal,
        },
        Err(error) => refused(&error.code, &error.message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Panics(Vec<ToolSpec>);

    impl Tools for Panics {
        fn specs(&self) -> &[ToolSpec] {
            &self.0
        }

        async fn run(&self, _: &str, _: Value) -> Result<Value, ToolError> {
            panic!("a bug in a tool")
        }
    }

    #[tokio::test]
    async fn a_tool_that_panics_is_one_failed_call() {
        let tools = Panics(vec![ToolSpec {
            definition: ToolDefinition {
                name: "boom".into(),
                description: String::new(),
                parameters: json!({}),
            },
            writes: false,
            terminal: false,
            max_output_bytes: DEFAULT_MAX_OUTPUT_BYTES,
        }]);
        let result = dispatch(&tools, "boom", "{}").await;
        assert!(!result.ok);
        assert!(result.result_json.contains("the tool failed unexpectedly"));
    }
}
