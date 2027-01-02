//! The port to the model (`llm-client.ts`) and the charging of its calls.

use std::{
    future::Future,
    sync::{Arc, Mutex, PoisonError},
    time::Instant,
};

use serde::Serialize;

use crate::{
    history::{estimate_tokens, BYTES_PER_TOKEN},
    message::{utf16_len, Message, ToolCall, ToolDefinition, Usage},
    signal::Signal,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LlmFinish {
    Stop,
    ToolCalls,
    Length,
    Aborted,
}

/// What the model says. Every call ends with `Done` or `Error`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum LlmEvent {
    Token {
        text: String,
    },
    Reasoning {
        chars: u64,
        text: String,
    },
    /// A call the model began to write: its arguments are still coming, and [`LlmEvent::ToolCall`] may
    /// never follow if the answer fails or is aborted.
    ToolCallStart {
        id: String,
        name: String,
    },
    ToolCall {
        tool_call: ToolCall,
    },
    Usage(Usage),
    Done {
        finish_reason: LlmFinish,
    },
    /// A fixed message, never the provider's words.
    Error {
        code: &'static str,
        message: &'static str,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReasoningEffort {
    None,
    Low,
    High,
    Max,
}

/// What one call of a loop asks for beyond the turn's settings. What is `None` keeps those.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CallOptions {
    /// A name for the step the turn is in, for who records or routes calls. Never sent to the provider.
    pub phase: Option<&'static str>,
    pub reasoning_effort: Option<ReasoningEffort>,
    /// Replaces [`crate::Limits::max_completion_tokens`]; the turn's budget still bounds it.
    pub max_tokens: Option<u64>,
    /// The tools are still sent but none is to be called: the model is told so and what it calls anyway
    /// is ignored.
    pub no_tool_calls: bool,
}

/// Who a turn's calls are made for, as its log and its usage events name them.
#[derive(Clone, Debug, Default)]
pub struct Caller {
    pub agent: &'static str,
    /// The turn or the job.
    pub id: String,
}

impl Caller {
    /// The span that puts the caller on every log line of the calls made inside it.
    #[must_use]
    pub fn span(&self) -> tracing::Span {
        tracing::info_span!("agent_call", agent = self.agent, turn = %self.id)
    }
}

/// What one call was and cost, never what was said in it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallRecord {
    pub agent: &'static str,
    pub turn: String,
    pub phase: Option<&'static str>,
    /// 2 for the retry of a cut answer.
    pub attempt: u32,
    pub model: String,
    pub effort: Option<ReasoningEffort>,
    pub max_tokens: u64,
    pub finish_reason: &'static str,
    pub cache_hit_tokens: Option<u64>,
    pub reasoning_tokens: Option<u64>,
    pub duration_ms: u64,
}

impl LlmFinish {
    const fn name(self) -> &'static str {
        match self {
            Self::Stop => "stop",
            Self::ToolCalls => "tool_calls",
            Self::Length => "length",
            Self::Aborted => "aborted",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ChatRequest<'a> {
    pub messages: &'a [Message],
    pub tools: &'a [ToolDefinition],
    pub max_tokens: u64,
    pub reasoning_effort: Option<ReasoningEffort>,
    /// See [`CallOptions::phase`].
    pub phase: Option<&'static str>,
    /// See [`CallRecord::attempt`]. Never sent to the provider.
    pub attempt: u32,
}

pub trait Llm: Send + Sync {
    /// The model that answers, for the record of each call.
    fn model(&self) -> &str {
        Default::default()
    }

    fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        signal: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) -> impl Future<Output = ()> + Send;
}

/// What a set of calls has cost. Clones share the count.
#[derive(Clone, Debug, Default)]
pub struct Meter(Arc<Mutex<(u64, Vec<Usage>)>>);

impl Meter {
    #[must_use]
    pub fn tokens(&self) -> u64 {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).0
    }

    /// What the provider reported of each call that got to report.
    #[must_use]
    pub fn usages(&self) -> Vec<Usage> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .1
            .clone()
    }

    fn add(&self, tokens: u64, usage: Option<Usage>) {
        let mut state = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        state.0 += tokens;
        state.1.extend(usage);
    }
}

/// Passes a call's events through and charges it however it ends. The provider reports usage last, so a call
/// that errored or was aborted is charged an estimate: otherwise aborting would use the model for free.
/// Each call is logged, and its record handed back for the caller to put its name on.
pub(crate) async fn metered_call<L: Llm>(
    llm: &L,
    request: ChatRequest<'_>,
    signal: &Signal,
    meter: &Meter,
    emit: &mut (dyn FnMut(LlmEvent) + Send),
) -> CallRecord {
    let started = Instant::now();
    let mut finish = "interrupted";
    let mut reported = None;
    let mut output = 0;
    llm.stream_chat(request, signal, &mut |event| {
        match &event {
            LlmEvent::Usage(usage) => reported = Some(*usage),
            LlmEvent::Token { text } => output += utf16_len(text),
            LlmEvent::Reasoning { chars, .. } => output += chars,
            LlmEvent::ToolCall { tool_call } => {
                output += utf16_len(&tool_call.name) + utf16_len(&tool_call.arguments_json);
            }
            // The whole call is counted when it arrives.
            LlmEvent::ToolCallStart { .. } => {}
            LlmEvent::Done { finish_reason } => finish = finish_reason.name(),
            LlmEvent::Error { .. } => finish = "error",
        }
        emit(event);
    })
    .await;
    let tokens = reported.map_or_else(
        || {
            let prompt: u64 = request.messages.iter().map(estimate_tokens).sum();
            let tools = serde_json::to_string(request.tools).unwrap_or_default();
            prompt + (utf16_len(&tools) + output).div_ceil(BYTES_PER_TOKEN)
        },
        |usage| usage.total_tokens,
    );
    meter.add(tokens, reported);
    let record = CallRecord {
        phase: request.phase,
        attempt: request.attempt,
        model: llm.model().to_owned(),
        effort: request.reasoning_effort,
        max_tokens: request.max_tokens,
        finish_reason: finish,
        cache_hit_tokens: reported.and_then(|usage| usage.cache_hit_tokens),
        reasoning_tokens: reported.and_then(|usage| usage.reasoning_tokens),
        duration_ms: u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        ..CallRecord::default()
    };
    tracing::info!(
        phase = record.phase,
        attempt = record.attempt,
        model = record.model,
        effort = ?record.effort,
        max_tokens = record.max_tokens,
        finish_reason = record.finish_reason,
        prompt_tokens = reported.map(|usage| usage.prompt_tokens),
        cache_hit_tokens = record.cache_hit_tokens,
        completion_tokens = reported.map(|usage| usage.completion_tokens),
        reasoning_tokens = record.reasoning_tokens,
        duration_ms = record.duration_ms,
        "model call"
    );
    record
}

/// A model whose calls are charged to `meter`: for the sub-turns a hook launches.
#[derive(Debug)]
pub struct Metered<'a, L> {
    pub llm: &'a L,
    pub meter: Meter,
}

impl<L: Llm> Llm for Metered<'_, L> {
    fn model(&self) -> &str {
        self.llm.model()
    }

    async fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        signal: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        let _record = metered_call(self.llm, request, signal, &self.meter, emit).await;
    }
}
