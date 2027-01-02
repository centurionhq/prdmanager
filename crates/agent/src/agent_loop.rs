//! `agent-loop.ts`: call the model, run the tools it asks for, feed the results back, until it stops, the
//! iterations or the budget run out, or the turn is aborted.

use serde_json::{json, Value};
use tracing::Instrument;

use crate::{
    event::{Event, FinishReason},
    fence::{fence_untrusted, tool_result},
    history::{self, estimate_tokens, ResendStep, BYTES_PER_TOKEN},
    hooks::{Checkpoint, Hooks},
    llm::{
        metered_call, CallOptions, CallRecord, Caller, ChatRequest, Llm, LlmEvent, LlmFinish,
        Meter, ReasoningEffort,
    },
    message::{utf16_len, Message, ToolCall, ToolDefinition, Usage},
    signal::Signal,
    tools::{dispatch, Tools},
};

const DEFAULT_MAX_ITERATIONS: u32 = 8;
const DEFAULT_MAX_TOKENS_PER_TURN: u64 = 160_000;
/// A cap on generation only, and the floor under a caller's higher one.
const DEFAULT_MAX_COMPLETION_TOKENS: u64 = 8_000;
/// With less than this left, the turn's last answer is asked for without tools.
const FINAL_ANSWER_HEADROOM_TOKENS: u64 = 40_000;
const FINAL_ANSWER_MAX_COMPLETION_TOKENS: u64 = 16_000;
const FINAL_ANSWER_INSTRUCTION: &str = "No quedan herramientas disponibles en este turno: no intentes llamar ninguna, en ninguna forma. Respondé ahora, con lo que ya averiguaste, y decí explícitamente qué quedó sin verificar.";
const NO_CALLS_INSTRUCTION: &str = "En este turno no se puede llamar ninguna herramienta: no intentes llamar ninguna, en ninguna forma. Contestá en texto.";
const CONTINUE_INSTRUCTION: &str = "Tu respuesta anterior se cortó por el límite de salida. Seguí donde quedaste, sin repetir lo ya hecho, y escribí los archivos en partes más chicas.";
const VERIFICATION_NOTE: &str = "Verificación automática del servidor, no la escribió la persona: escribiste en el documento y no revisaste qué falta para publicarlo. Este es el resultado; tenelo en cuenta antes de decir que está listo.";

/// Told once, while tools are still offered, when less than `below` tokens of the budget remain.
#[derive(Clone, Debug)]
pub struct WrapUp {
    pub below: u64,
    pub content: String,
}

#[derive(Clone, Debug)]
pub struct Limits {
    pub max_iterations: u32,
    /// Ceiling on prompt and completion tokens of the turn.
    pub max_tokens_per_turn: u64,
    pub max_completion_tokens: u64,
    pub max_history_messages: usize,
    /// Leading messages resent whole however long the turn gets.
    pub pinned_messages: usize,
    pub resend_step: Option<ResendStep>,
    pub wrap_up: Option<WrapUp>,
    /// How many times in the turn an answer cut by the output limit is asked to go on, without reasoning.
    /// Never twice in a row: a retry that is cut too ends the turn.
    pub max_continuations: u32,
    pub continue_instruction: String,
    /// Whether running out of iterations asks for one last answer without tools: off where nobody
    /// reads what the model says.
    pub closing_answer: bool,
    /// With less than this left of the turn's budget, the last answer is asked for without tools.
    pub final_answer_headroom: u64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_iterations: DEFAULT_MAX_ITERATIONS,
            max_tokens_per_turn: DEFAULT_MAX_TOKENS_PER_TURN,
            max_completion_tokens: DEFAULT_MAX_COMPLETION_TOKENS,
            max_history_messages: history::DEFAULT_MAX_HISTORY_MESSAGES,
            pinned_messages: 0,
            resend_step: None,
            wrap_up: None,
            max_continuations: 0,
            continue_instruction: CONTINUE_INSTRUCTION.into(),
            closing_answer: true,
            final_answer_headroom: FINAL_ANSWER_HEADROOM_TOKENS,
        }
    }
}

pub struct LoopInput<'a, L, T, H, C> {
    pub llm: &'a L,
    pub tools: &'a T,
    pub hooks: &'a H,
    pub checkpoint: &'a C,
    /// The whole conversation, ending with this turn's message from the person.
    pub messages: Vec<Message>,
    pub caller: Caller,
    /// Stamped on the assistant messages; never sent to the provider.
    pub model: Option<String>,
    pub limits: Limits,
    pub reasoning_effort: Option<ReasoningEffort>,
    pub signal: Signal,
    /// What sub-turns spend: it comes out of this turn's budget and is charged with it.
    pub side: Meter,
}

#[derive(Debug)]
pub struct LoopResult {
    pub new_messages: Vec<Message>,
    pub finish_reason: FinishReason,
    /// What the turn owes the quota.
    pub charged_tokens: u64,
}

type Emit<'e> = dyn FnMut(Event) + Send + 'e;

/// What one call to the model produced.
struct Reply {
    text: String,
    reasoning: String,
    calls: Vec<ToolCall>,
    usage: Option<Usage>,
    finish: Option<LlmFinish>,
    failed: bool,
}

struct State<'a, L, T, H, C> {
    input: LoopInput<'a, L, T, H, C>,
    /// Everything the model has been told; `new_messages` is what of it is persisted.
    history: Vec<Message>,
    new_messages: Vec<Message>,
    definitions: Vec<ToolDefinition>,
    meter: Meter,
    /// Tokens the provider reported for the loop's own calls.
    used: u64,
    /// Verification: something written and not checked, anything written, already reviewed.
    unchecked: bool,
    wrote: bool,
    reviewed: bool,
}

/// Runs the loop. Emits `message_start` first and `done` last, however it ends.
pub async fn run_agent_loop<L: Llm, T: Tools, H: Hooks, C: Checkpoint>(
    mut input: LoopInput<'_, L, T, H, C>,
    emit: &mut Emit<'_>,
) -> LoopResult {
    emit(Event::MessageStart);
    let history = std::mem::take(&mut input.messages);
    let definitions = input
        .tools
        .specs()
        .iter()
        .map(|s| s.definition.clone())
        .collect();
    let mut state = State {
        input,
        history,
        new_messages: vec![],
        definitions,
        meter: Meter::default(),
        used: 0,
        unchecked: false,
        wrote: false,
        reviewed: false,
    };
    let span = state.input.caller.span();
    let finish_reason = state.iterate(emit).instrument(span).await;
    emit(Event::Done { finish_reason });
    LoopResult {
        charged_tokens: state.meter.tokens() + state.input.side.tokens(),
        new_messages: history::seal_unanswered_tool_calls(state.new_messages),
        finish_reason,
    }
}

impl<L: Llm, T: Tools, H: Hooks, C: Checkpoint> State<'_, L, T, H, C> {
    fn left(&self) -> u64 {
        self.input
            .limits
            .max_tokens_per_turn
            .saturating_sub(self.used + self.input.side.tokens())
    }

    async fn call(
        &self,
        messages: &[Message],
        tools: &[ToolDefinition],
        max_tokens: u64,
        options: CallOptions,
        attempt: u32,
        emit: &mut Emit<'_>,
    ) -> Reply {
        let mut reply = Reply {
            text: String::new(),
            reasoning: String::new(),
            calls: vec![],
            usage: None,
            finish: None,
            failed: false,
        };
        let request = ChatRequest {
            messages,
            tools,
            max_tokens,
            reasoning_effort: options.reasoning_effort.or(self.input.reasoning_effort),
            phase: options.phase,
            attempt,
        };
        let offers_tools = !tools.is_empty() && !options.no_tool_calls;
        // Told once the call is over, when all its record is known, and before what it asked to run.
        let mut asked = vec![];
        let record = metered_call(
            self.input.llm,
            request,
            &self.input.signal,
            &self.meter,
            &mut |event| match event {
                LlmEvent::Token { text } => {
                    reply.text.push_str(&text);
                    emit(Event::Token { text });
                }
                LlmEvent::ToolCallStart { id, name } => {
                    if offers_tools {
                        emit(Event::ToolCallStart { id, name });
                    }
                }
                // A call with no tools offered has nothing to run: it is not even shown.
                LlmEvent::ToolCall { tool_call } => {
                    if offers_tools {
                        reply.calls.push(tool_call.clone());
                        asked.push(Event::ToolCall { tool_call });
                    }
                }
                LlmEvent::Reasoning { chars, text } => {
                    reply.reasoning.push_str(&text);
                    emit(Event::Reasoning { chars });
                }
                LlmEvent::Usage(usage) => reply.usage = Some(usage),
                LlmEvent::Error { code, message } => {
                    reply.failed = true;
                    emit(Event::Error {
                        code,
                        message: message.into(),
                    });
                }
                LlmEvent::Done { finish_reason } => reply.finish = Some(finish_reason),
            },
        )
        .await;
        if let Some(usage) = reply.usage {
            emit(Event::Usage {
                prompt_tokens: usage.prompt_tokens,
                completion_tokens: usage.completion_tokens,
                total_tokens: usage.total_tokens,
                call: CallRecord {
                    agent: self.input.caller.agent,
                    turn: self.input.caller.id.clone(),
                    ..record
                },
            });
        }
        asked.into_iter().for_each(emit);
        reply
    }

    fn aborted(&self, reply: &Reply) -> bool {
        reply.finish == Some(LlmFinish::Aborted) || self.input.signal.aborted()
    }

    fn assistant(&self, reply: &Reply) -> Message {
        let mut message = Message::assistant(reply.text.clone());
        message.reasoning_content = Some(reply.reasoning.clone()).filter(|r| !r.is_empty());
        message.tool_calls.clone_from(&reply.calls);
        message.model.clone_from(&self.input.model);
        message.usage = reply.usage;
        message
    }

    fn keep(&mut self, message: Message) {
        self.history.push(message.clone());
        self.new_messages.push(message);
    }

    /// What the person already read is part of the conversation. A half-made call is not.
    fn keep_partial(&mut self, text: String) {
        if !text.is_empty() {
            let mut message = Message::assistant(text);
            message.model.clone_from(&self.input.model);
            self.new_messages.push(message);
        }
    }

    fn answer(&mut self, call: &ToolCall, result_json: String, ok: bool, emit: &mut Emit<'_>) {
        let message = tool_result(call, &result_json);
        emit(Event::ToolResult {
            tool_call: call.clone(),
            result_json,
            ok,
            skipped: false,
        });
        self.history.push(Message {
            tool_ok: (!ok).then_some(false),
            ..message.clone()
        });
        self.new_messages.push(Message {
            tool_ok: Some(ok),
            ..message
        });
    }

    async fn verify(&mut self) -> Option<Message> {
        if !std::mem::take(&mut self.unchecked) {
            return None;
        }
        let found = self.input.hooks.verify().await?;
        Some(Message::user(format!(
            "{VERIFICATION_NOTE}\n{}",
            fence_untrusted("requirements", &found.to_string())
        )))
    }

    async fn iterate(&mut self, emit: &mut Emit<'_>) -> FinishReason {
        let limits = self.input.limits.clone();
        let mut continuations = 0;
        let mut wrapping_up = false;
        // The call about to be made is the retry of a cut answer.
        let mut retrying = false;
        for call in 0..limits.max_iterations {
            if self.input.signal.aborted() {
                return FinishReason::Aborted;
            }
            if self.left() < limits.final_answer_headroom {
                let reason = FinishReason::TokenBudgetExceeded;
                return self.final_answer(reason, retrying, emit).await;
            }
            // Said before the tools go, so what is half made can still be finished.
            if let Some(wrap_up) = limits
                .wrap_up
                .as_ref()
                .filter(|w| !wrapping_up && self.left() < w.below)
            {
                wrapping_up = true;
                self.history.push(Message::user(wrap_up.content.clone()));
            }

            let resend = history::resend_window(
                &self.history,
                limits.max_history_messages,
                limits.pinned_messages,
                limits.resend_step,
            );
            let definitions = serde_json::to_string(&self.definitions).unwrap_or_default();
            let prompt = utf16_len(&definitions).div_ceil(BYTES_PER_TOKEN)
                + resend.iter().map(estimate_tokens).sum::<u64>();
            let mut options = self.input.hooks.call_options(call);
            if retrying {
                // Reasoning spends the same output limit the answer was cut by.
                options.reasoning_effort = Some(ReasoningEffort::None);
            }
            // The room to write never shrinks below the default as the history grows.
            let max_tokens = options
                .max_tokens
                .unwrap_or(limits.max_completion_tokens)
                .min(DEFAULT_MAX_COMPLETION_TOKENS.max(self.left().saturating_sub(prompt)));
            let attempt = 1 + u32::from(retrying);
            let reply = self.step(resend, max_tokens, options, attempt, emit).await;
            self.used += reply.usage.map_or(0, |u| u.total_tokens);

            if reply.failed || self.aborted(&reply) {
                self.keep_partial(reply.text);
                return if reply.failed {
                    FinishReason::Error
                } else {
                    FinishReason::Aborted
                };
            }

            let cut = reply.finish == Some(LlmFinish::Length);
            let cut_twice = cut && retrying;
            let goes_on = cut && !cut_twice && continuations < limits.max_continuations;
            retrying = goes_on;
            // An answer that was all reasoning leaves nothing to keep or to resend.
            if !goes_on || !reply.text.is_empty() || !reply.calls.is_empty() {
                let mut message = self.assistant(&reply);
                if cut {
                    message.tool_calls = message
                        .tool_calls
                        .into_iter()
                        .map(history::with_valid_arguments)
                        .collect();
                }
                self.keep(message);
            }
            if cut {
                self.refuse_cut(&reply.calls, emit).await;
            }
            if goes_on {
                continuations += 1;
                self.history
                    .push(Message::user(limits.continue_instruction.clone()));
                continue;
            }
            if cut_twice {
                return FinishReason::TruncatedTwice;
            }
            if cut {
                return FinishReason::Truncated;
            }
            if reply.calls.is_empty() || reply.finish != Some(LlmFinish::ToolCalls) {
                return FinishReason::Stop;
            }
            if let Some(finish) = self.run_tools(&reply.calls, emit).await {
                return finish;
            }
        }
        if !limits.closing_answer {
            return FinishReason::MaxIterations;
        }
        self.final_answer(FinishReason::MaxIterations, retrying, emit)
            .await
    }

    /// The calls of a cut answer are answered, not run: their arguments may be half written.
    async fn refuse_cut(&mut self, calls: &[ToolCall], emit: &mut Emit<'_>) {
        for call in calls {
            let result = json!({"error": "output_cut", "message": "the answer was cut by the output limit; this call was not run"}).to_string();
            self.answer(call, result, false, emit);
        }
        self.input.checkpoint.save(&self.new_messages).await;
    }

    /// Runs what the model asked for; `Some` ends the turn.
    async fn run_tools(&mut self, calls: &[ToolCall], emit: &mut Emit<'_>) -> Option<FinishReason> {
        // Saved before anything runs: after a kill, the history still says what was asked for.
        self.input.checkpoint.save(&self.new_messages).await;
        for (index, call) in calls.iter().enumerate() {
            if self.input.signal.aborted() {
                return Some(FinishReason::Aborted);
            }
            let result = dispatch(self.input.tools, &call.name, &call.arguments_json).await;
            self.answer(call, result.result_json, result.ok, emit);
            if result.ok {
                let writes = self
                    .input
                    .tools
                    .specs()
                    .iter()
                    .any(|s| s.definition.name == call.name && s.writes);
                self.wrote |= writes;
                if self.input.hooks.check_tool() == Some(call.name.as_str()) {
                    self.unchecked = false;
                } else if writes {
                    self.unchecked = true;
                }
            }
            if result.terminal {
                self.verify().await;
                self.skip(&calls[index + 1..], emit);
                return Some(FinishReason::AwaitingUser);
            }
            self.input.checkpoint.save(&self.new_messages).await;
        }
        // Told to the model before its next call, and never persisted: the person did not say it.
        if let Some(note) = self.verify().await {
            self.history.push(note);
        }
        if self.wrote && !std::mem::replace(&mut self.reviewed, true) {
            if let Some(findings) = self.input.hooks.review(&self.input.signal).await {
                self.history.push(findings);
            }
        }
        None
    }

    /// Answers the calls left behind a terminal tool, which the protocol requires, without running them.
    fn skip(&mut self, calls: &[ToolCall], emit: &mut Emit<'_>) {
        for call in calls {
            let result_json: Value = json!({"skipped": true, "message": "not run: the turn is waiting for the person to answer"});
            let result_json = result_json.to_string();
            // It did not run, so a later turn must not take its arguments for written.
            self.new_messages.push(Message {
                tool_ok: Some(false),
                ..tool_result(call, &result_json)
            });
            emit(Event::ToolResult {
                tool_call: call.clone(),
                result_json,
                ok: true,
                skipped: true,
            });
        }
    }

    /// One call of the loop, as its options ask.
    async fn step(
        &self,
        mut resend: Vec<Message>,
        max_tokens: u64,
        options: CallOptions,
        attempt: u32,
        emit: &mut Emit<'_>,
    ) -> Reply {
        if options.no_tool_calls {
            resend.push(Message::user(NO_CALLS_INSTRUCTION));
            return self
                .answer_in_words(&resend, max_tokens, options, attempt, emit)
                .await;
        }
        let tools = &self.definitions;
        self.call(&resend, tools, max_tokens, options, attempt, emit)
            .await
    }

    /// A call whose answer can only be words. The tools stay in it, so that its head is the same as that
    /// of the other calls and is read from the cache: `tool_choice: "none"` would take them out of the
    /// prompt. A model that only calls one anyway is asked again without them.
    async fn answer_in_words(
        &self,
        messages: &[Message],
        max_tokens: u64,
        options: CallOptions,
        attempt: u32,
        emit: &mut Emit<'_>,
    ) -> Reply {
        let reply = self
            .call(
                messages,
                &self.definitions,
                max_tokens,
                options,
                attempt,
                emit,
            )
            .await;
        if !reply.text.is_empty() || reply.finish != Some(LlmFinish::ToolCalls) {
            return reply;
        }
        // Both calls were paid for: the turn's budget and what is saved count them.
        let mut again = self
            .call(messages, &[], max_tokens, options, attempt, emit)
            .await;
        again.usage = match (reply.usage, again.usage) {
            (Some(first), Some(second)) => Some(first.plus(second)),
            (first, second) => first.or(second),
        };
        again
    }

    /// One more call that may call no tool, so the model can only answer with what it gathered.
    /// `reason` is how the turn ends if that answer comes out whole.
    async fn final_answer(
        &mut self,
        reason: FinishReason,
        retrying: bool,
        emit: &mut Emit<'_>,
    ) -> FinishReason {
        if self.input.signal.aborted() {
            return FinishReason::Aborted;
        }
        let limits = &self.input.limits;
        let mut resend = history::resend_window(
            &self.history,
            limits.max_history_messages,
            limits.pinned_messages,
            limits.resend_step,
        );
        resend.push(Message::user(FINAL_ANSWER_INSTRUCTION));
        let options = CallOptions {
            reasoning_effort: retrying.then_some(ReasoningEffort::None),
            no_tool_calls: true,
            ..CallOptions::default()
        };
        let reply = self
            .answer_in_words(
                &resend,
                // A small budget's last answer stays within what was kept for it.
                FINAL_ANSWER_MAX_COMPLETION_TOKENS.min(
                    limits
                        .final_answer_headroom
                        .max(DEFAULT_MAX_COMPLETION_TOKENS),
                ),
                options,
                1 + u32::from(retrying),
                emit,
            )
            .await;
        if !reply.text.is_empty() {
            let message = self.assistant(&reply);
            self.new_messages.push(message);
        }
        if reply.failed {
            FinishReason::Error
        } else if self.aborted(&reply) {
            FinishReason::Aborted
        } else if reply.finish == Some(LlmFinish::Length) {
            if retrying {
                FinishReason::TruncatedTwice
            } else {
                FinishReason::Truncated
            }
        } else {
            reason
        }
    }
}
