//! Sub-turns and the review of a document, against a scripted model.

use std::{collections::VecDeque, sync::Mutex};

use prdm_agent::{
    review_document, run_sub_turn, Abort, ChatRequest, Llm, LlmEvent, LlmFinish, ReviewRule,
    Signal, SubTurn, SubTurnFinish, TerminalTool, ToolCall, ToolDefinition, ToolError, ToolSpec,
    Tools, Usage, DEFAULT_MAX_OUTPUT_BYTES,
};
use serde_json::{json, Value};

struct Scripted(Mutex<VecDeque<Vec<LlmEvent>>>);

impl Scripted {
    fn new(replies: impl IntoIterator<Item = Vec<LlmEvent>>) -> Self {
        Self(Mutex::new(replies.into_iter().collect()))
    }
}

impl Llm for Scripted {
    async fn stream_chat(
        &self,
        _: ChatRequest<'_>,
        _: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        let reply = self
            .0
            .lock()
            .unwrap()
            .pop_front()
            .expect("a scripted reply");
        reply.into_iter().for_each(emit);
    }
}

fn says(text: &str) -> Vec<LlmEvent> {
    vec![
        LlmEvent::Token { text: text.into() },
        LlmEvent::Usage(Usage {
            total_tokens: 100,
            ..Usage::default()
        }),
        LlmEvent::Done {
            finish_reason: LlmFinish::Stop,
        },
    ]
}

fn calls_look() -> Vec<LlmEvent> {
    vec![
        LlmEvent::ToolCall {
            tool_call: ToolCall {
                id: "c1".into(),
                name: "look".into(),
                arguments_json: "{}".into(),
            },
        },
        LlmEvent::Done {
            finish_reason: LlmFinish::ToolCalls,
        },
    ]
}

struct Look(Vec<ToolSpec>);

impl Look {
    fn new(terminal: bool) -> Self {
        Self(vec![ToolSpec {
            definition: ToolDefinition {
                name: "look".into(),
                description: String::new(),
                parameters: json!({}),
            },
            writes: false,
            terminal,
            max_output_bytes: DEFAULT_MAX_OUTPUT_BYTES,
        }])
    }
}

impl Tools for Look {
    fn specs(&self) -> &[ToolSpec] {
        &self.0
    }

    async fn run(&self, _: &str, _: Value) -> Result<Value, ToolError> {
        Ok(json!({ "seen": true }))
    }
}

fn input(max_tokens: u64) -> SubTurn {
    SubTurn {
        system: "s".into(),
        prompt: "p".into(),
        images: vec![],
        max_tokens,
        max_iterations: 3,
        max_completion_tokens: 8_000,
    }
}

#[tokio::test]
async fn a_sub_turn_runs_its_tools_and_keeps_to_its_budget() {
    let (_abort, signal) = Abort::new();
    let llm = Scripted::new([calls_look(), says("found it")]);
    let result = run_sub_turn(&llm, &Look::new(false), input(10_000), &signal)
        .await
        .unwrap();
    assert_eq!(
        (result.finish, result.text.as_str()),
        (SubTurnFinish::Stop, "found it")
    );
    assert!(result.charged_tokens > 100);

    let none = Scripted::new([]);
    let result = run_sub_turn(&none, &Look::new(false), input(400), &signal)
        .await
        .unwrap();
    assert_eq!(result.finish, SubTurnFinish::TokenBudgetExceeded);
    let refused = run_sub_turn(&none, &Look::new(true), input(10_000), &signal).await;
    assert_eq!(refused.unwrap_err(), TerminalTool);
}

#[tokio::test]
async fn a_review_keeps_only_what_quotes_the_document() {
    let (_abort, signal) = Abort::new();
    let answer = json!({ "findings": [
        { "rule": "invented_metric", "quote": "90% más", "why": "sin fuente" },
        { "rule": "invented_metric", "quote": "no está en el texto", "why": "x" },
        { "rule": "otra", "quote": "90% más", "why": "x" },
    ] });
    let llm = Scripted::new([says(&format!("```json\n{answer}\n```")), says("no sé")]);
    let review = review_document(&llm, "Venderemos 90% más.", &signal).await;
    let findings = review.findings.unwrap();
    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].rule, ReviewRule::InventedMetric);
    assert_eq!(review.tokens, 100);
    assert!(review_document(&llm, "x", &signal).await.findings.is_none());
}
