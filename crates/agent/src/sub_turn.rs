//! A bounded turn the server launches on its own (`sub-turn.ts`; SDD-142, PRD-046 R14.7): its own prompt,
//! only the tools it is given and its own budget. It does not stop to ask: nobody is on the other side.
//! It cannot launch another: the model has no tool for it.

use crate::{
    fence::tool_result,
    history::estimate_tokens,
    llm::{metered_call, ChatRequest, Llm, LlmEvent, LlmFinish, Meter},
    message::{utf16_len, Image, Message, ToolCall, ToolDefinition},
    signal::Signal,
    tools::{dispatch, Tools},
};

pub const SUB_TURN_DEFAULT_ITERATIONS: u32 = 3;
/// The provider's cap on each answer, reasoning included.
pub const SUB_TURN_DEFAULT_COMPLETION_TOKENS: u64 = 8_000;
/// Less than this left for an answer is not worth a call.
const MIN_COMPLETION_TOKENS: u64 = 500;
const BYTES_PER_TOKEN: u64 = 4;

#[derive(Clone, Debug)]
pub struct SubTurn {
    pub system: String,
    pub prompt: String,
    /// Pictures that go with the prompt.
    pub images: Vec<Image>,
    /// Ceiling on prompt and completion tokens of all its calls.
    pub max_tokens: u64,
    pub max_iterations: u32,
    pub max_completion_tokens: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubTurnFinish {
    Stop,
    MaxIterations,
    TokenBudgetExceeded,
    Truncated,
    Aborted,
    Error,
}

#[derive(Debug)]
pub struct SubTurnResult {
    /// What the last call said.
    pub text: String,
    pub finish: SubTurnFinish,
    pub charged_tokens: u64,
}

/// A tool that ends a turn to wait for the person has no place in a sub-turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TerminalTool;

/// # Errors
/// One of `tools` is terminal; nothing was asked of the model.
pub async fn run_sub_turn<L: Llm, T: Tools>(
    llm: &L,
    tools: &T,
    input: SubTurn,
    signal: &Signal,
) -> Result<SubTurnResult, TerminalTool> {
    if tools.specs().iter().any(|spec| spec.terminal) {
        return Err(TerminalTool);
    }
    let definitions: Vec<ToolDefinition> = tools
        .specs()
        .iter()
        .map(|spec| spec.definition.clone())
        .collect();
    let definition_tokens = if definitions.is_empty() {
        0
    } else {
        let json = serde_json::to_string(&definitions).unwrap_or_default();
        utf16_len(&json).div_ceil(BYTES_PER_TOKEN)
    };
    let mut prompt = Message::user(input.prompt);
    prompt.images = input.images;
    let mut messages = vec![Message::system(input.system), prompt];
    let meter = Meter::default();
    let mut text = String::new();
    let done = |text, finish, meter: &Meter| {
        Ok(SubTurnResult {
            text,
            finish,
            charged_tokens: meter.tokens(),
        })
    };
    for _ in 0..input.max_iterations {
        if signal.aborted() {
            return done(text, SubTurnFinish::Aborted, &meter);
        }
        let spent =
            meter.tokens() + definition_tokens + messages.iter().map(estimate_tokens).sum::<u64>();
        let left = input.max_tokens.saturating_sub(spent);
        if left < MIN_COMPLETION_TOKENS {
            return done(text, SubTurnFinish::TokenBudgetExceeded, &meter);
        }
        let mut calls: Vec<ToolCall> = Vec::new();
        let mut reasoning = String::new();
        let mut reason = None;
        let mut failed = false;
        text = String::new();
        let request = ChatRequest {
            messages: &messages,
            tools: &definitions,
            max_tokens: input.max_completion_tokens.min(left),
            reasoning_effort: None,
            phase: None,
            attempt: 1,
        };
        let _record = metered_call(llm, request, signal, &meter, &mut |event| match event {
            LlmEvent::Token { text: said } => text.push_str(&said),
            LlmEvent::Reasoning { text: thought, .. } => reasoning.push_str(&thought),
            LlmEvent::ToolCall { tool_call } => calls.push(tool_call),
            LlmEvent::Done { finish_reason } => reason = Some(finish_reason),
            LlmEvent::Error { .. } => failed = true,
            LlmEvent::ToolCallStart { .. } | LlmEvent::Usage(_) => {}
        })
        .await;
        let ended = match reason {
            _ if failed => Some(SubTurnFinish::Error),
            Some(LlmFinish::Aborted) => Some(SubTurnFinish::Aborted),
            _ if signal.aborted() => Some(SubTurnFinish::Aborted),
            Some(LlmFinish::Length) => Some(SubTurnFinish::Truncated),
            Some(LlmFinish::ToolCalls) if !calls.is_empty() => None,
            _ => Some(SubTurnFinish::Stop),
        };
        if let Some(finish) = ended {
            return done(text, finish, &meter);
        }
        let mut asked = Message::assistant(text.clone());
        asked.reasoning_content = Some(reasoning).filter(|r| !r.is_empty());
        asked.tool_calls.clone_from(&calls);
        messages.push(asked);
        for call in &calls {
            let result = dispatch(tools, &call.name, &call.arguments_json).await;
            messages.push(tool_result(call, &result.result_json));
        }
    }
    done(text, SubTurnFinish::MaxIterations, &meter)
}
