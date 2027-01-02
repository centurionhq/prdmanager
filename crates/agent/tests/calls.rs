//! What each call of a loop asks of the model, and what the loop says while it answers.

use std::{collections::VecDeque, sync::Mutex};

use prdm_agent::{
    run_agent_loop, Abort, CallOptions, Caller, ChatRequest, Event, FinishReason, Hooks, Limits,
    Llm, LlmEvent, LlmFinish, LoopInput, LoopResult, Message, Meter, ReasoningEffort, Signal,
    ToolCall, ToolDefinition, ToolError, ToolSpec, Tools, Usage,
};
use serde_json::Value;

/// What a call asked for.
#[derive(Debug, PartialEq)]
struct Asked {
    phase: Option<&'static str>,
    effort: Option<ReasoningEffort>,
    max_tokens: u64,
}

struct Scripted {
    replies: Mutex<VecDeque<Vec<LlmEvent>>>,
    asked: Mutex<Vec<Asked>>,
    offered: Mutex<Vec<usize>>,
}

impl Scripted {
    fn new(replies: impl IntoIterator<Item = Vec<LlmEvent>>) -> Self {
        Self {
            replies: Mutex::new(replies.into_iter().collect()),
            asked: Mutex::default(),
            offered: Mutex::default(),
        }
    }
}

impl Llm for Scripted {
    fn model(&self) -> &'static str {
        "fake"
    }

    async fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        _: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        self.offered.lock().unwrap().push(request.tools.len());
        self.asked.lock().unwrap().push(Asked {
            phase: request.phase,
            effort: request.reasoning_effort,
            max_tokens: request.max_tokens,
        });
        let reply = self.replies.lock().unwrap().pop_front();
        reply.expect("a scripted reply").into_iter().for_each(emit);
    }
}

/// One tool on offer; no scripted reply gets as far as running it.
struct Offer(Vec<ToolSpec>);

impl Offer {
    fn new() -> Self {
        Self(vec![ToolSpec {
            definition: ToolDefinition {
                name: "echo".into(),
                description: "Returns its text.".into(),
                parameters: serde_json::json!({"type": "object"}),
            },
            writes: false,
            terminal: false,
            max_output_bytes: 100,
        }])
    }
}

impl Tools for Offer {
    fn specs(&self) -> &[ToolSpec] {
        &self.0
    }

    async fn run(&self, _: &str, arguments: Value) -> Result<Value, ToolError> {
        Ok(arguments)
    }
}

fn answer(finish_reason: LlmFinish) -> Vec<LlmEvent> {
    vec![
        LlmEvent::Token {
            text: "texto".into(),
        },
        LlmEvent::Done { finish_reason },
    ]
}

async fn run<H: Hooks>(llm: &Scripted, hooks: &H, limits: Limits) -> (LoopResult, Vec<Event>) {
    let (_abort, signal) = Abort::new();
    let input = LoopInput {
        llm,
        tools: &Offer::new(),
        hooks,
        checkpoint: &(),
        caller: Caller {
            agent: "test",
            id: "t1".into(),
        },
        messages: vec![Message::user("hacelo")],
        model: None,
        limits,
        reasoning_effort: Some(ReasoningEffort::High),
        signal,
        side: Meter::default(),
    };
    let mut events = vec![];
    let result = run_agent_loop(input, &mut |event| events.push(event)).await;
    (result, events)
}

fn continuing(max_continuations: u32) -> Limits {
    Limits {
        max_continuations,
        ..Limits::default()
    }
}

struct Phased;

impl Hooks for Phased {
    fn call_options(&self, call: u32) -> CallOptions {
        if call == 0 {
            CallOptions {
                phase: Some("plan"),
                reasoning_effort: Some(ReasoningEffort::Max),
                max_tokens: Some(1_234),
                ..CallOptions::default()
            }
        } else {
            CallOptions::default()
        }
    }
}

#[tokio::test]
async fn each_call_takes_its_own_options_and_falls_back_to_the_turns() {
    let llm = Scripted::new([answer(LlmFinish::Length), answer(LlmFinish::Stop)]);
    let limits = Limits {
        max_completion_tokens: 20_000,
        ..continuing(1)
    };

    run(&llm, &Phased, limits).await;

    let asked = llm.asked.lock().unwrap();
    assert_eq!(
        asked[0],
        Asked {
            phase: Some("plan"),
            effort: Some(ReasoningEffort::Max),
            max_tokens: 1_234,
        }
    );
    assert_eq!(asked[1].phase, None);
    assert_eq!(asked[1].max_tokens, 20_000);
}

#[tokio::test]
async fn a_tool_call_is_told_as_soon_as_it_starts() {
    let mut reply = vec![LlmEvent::ToolCallStart {
        id: "c1".into(),
        name: "echo".into(),
    }];
    reply.extend(answer(LlmFinish::Stop));
    let llm = Scripted::new([reply]);

    let (_, events) = run(&llm, &(), Limits::default()).await;

    assert_eq!(
        serde_json::to_value(&events[1]).unwrap(),
        serde_json::json!({"type": "tool_call_start", "id": "c1", "name": "echo"})
    );
}

#[tokio::test]
async fn a_cut_answer_is_retried_once_without_reasoning_and_then_goes_on() {
    let llm = Scripted::new([
        answer(LlmFinish::Length),
        answer(LlmFinish::Stop),
        answer(LlmFinish::Stop),
    ]);

    let (result, _) = run(&llm, &Phased, continuing(4)).await;

    assert_eq!(result.finish_reason, FinishReason::Stop);
    let asked = llm.asked.lock().unwrap();
    assert_eq!(asked[1].effort, Some(ReasoningEffort::None));
}

#[tokio::test]
async fn two_cuts_in_a_row_stop_the_turn_with_their_own_reason() {
    let llm = Scripted::new([answer(LlmFinish::Length), answer(LlmFinish::Length)]);

    let (result, events) = run(&llm, &(), continuing(4)).await;

    assert_eq!(result.finish_reason, FinishReason::TruncatedTwice);
    assert_eq!(llm.asked.lock().unwrap().len(), 2);
    assert_eq!(
        serde_json::to_value(events.last()).unwrap(),
        serde_json::json!({"type": "done", "finishReason": "truncated_twice"})
    );
}

fn failed_after(text: &str) -> Vec<LlmEvent> {
    vec![
        LlmEvent::Token { text: text.into() },
        LlmEvent::Error {
            code: "llm_error",
            message: "no disponible",
        },
    ]
}

#[tokio::test]
async fn a_provider_error_ends_as_an_error_and_keeps_what_was_said() {
    let llm = Scripted::new([failed_after("a medias")]);

    let (result, _) = run(&llm, &(), Limits::default()).await;

    assert_eq!(result.finish_reason, FinishReason::Error);
    assert_eq!(result.new_messages.len(), 1);
    assert_eq!(result.new_messages[0].content, "a medias");
}

#[tokio::test]
async fn out_of_iterations_there_is_a_closing_answer() {
    let call = LlmEvent::ToolCall {
        tool_call: ToolCall {
            id: "c1".into(),
            name: "echo".into(),
            arguments_json: "{}".into(),
        },
    };
    let asks = vec![
        call,
        LlmEvent::Done {
            finish_reason: LlmFinish::ToolCalls,
        },
    ];
    let llm = Scripted::new([asks, answer(LlmFinish::Stop)]);
    let limits = Limits {
        max_iterations: 1,
        ..Limits::default()
    };

    let (result, _) = run(&llm, &(), limits).await;

    assert_eq!(result.finish_reason, FinishReason::MaxIterations);
    assert_eq!(result.new_messages.last().unwrap().content, "texto");
}

#[tokio::test]
async fn the_usage_event_records_the_call_and_nothing_of_what_was_said() {
    let mut reply = answer(LlmFinish::Stop);
    reply.insert(
        1,
        LlmEvent::Usage(Usage {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
            cache_hit_tokens: Some(8),
            cache_miss_tokens: Some(2),
            reasoning_tokens: Some(3),
        }),
    );
    let llm = Scripted::new([reply]);

    let (_, events) = run(&llm, &Phased, Limits::default()).await;

    let mut usage = events
        .iter()
        .map(|event| serde_json::to_value(event).unwrap())
        .find(|event| event["type"] == "usage")
        .expect("a usage event");
    assert!(usage["durationMs"].take().is_u64());
    assert_eq!(
        usage,
        serde_json::json!({
            "type": "usage", "agent": "test", "turn": "t1", "phase": "plan", "attempt": 1,
            "model": "fake", "effort": "max", "maxTokens": 1_234, "finishReason": "stop",
            "promptTokens": 10, "completionTokens": 5, "totalTokens": 15,
            "cacheHitTokens": 8, "reasoningTokens": 3, "durationMs": null,
        })
    );
}

fn only_calls() -> Vec<LlmEvent> {
    vec![
        LlmEvent::ToolCall {
            tool_call: ToolCall {
                id: "c1".into(),
                name: "echo".into(),
                arguments_json: "{}".into(),
            },
        },
        LlmEvent::Done {
            finish_reason: LlmFinish::ToolCalls,
        },
    ]
}

#[tokio::test]
async fn the_last_answer_keeps_the_tools_and_drops_them_only_for_a_model_that_still_calls() {
    let llm = Scripted::new([only_calls(), only_calls(), answer(LlmFinish::Stop)]);
    let limits = Limits {
        max_iterations: 1,
        ..Limits::default()
    };

    let (result, _) = run(&llm, &(), limits).await;

    assert_eq!(
        *llm.offered.lock().unwrap(),
        [1, 1, 0],
        "tools in each call"
    );
    assert_eq!(result.new_messages.last().unwrap().content, "texto");
}

#[tokio::test]
async fn a_last_answer_asked_twice_saves_and_reports_what_both_calls_spent() {
    let spent = |mut reply: Vec<LlmEvent>| {
        let usage = Usage {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
            ..Usage::default()
        };
        reply.insert(0, LlmEvent::Usage(usage));
        reply
    };
    // The first call of the loop, then the last answer: a tool call, and again without tools.
    let llm = Scripted::new([
        only_calls(),
        spent(only_calls()),
        spent(answer(LlmFinish::Stop)),
    ]);
    let limits = Limits {
        max_iterations: 1,
        ..Limits::default()
    };

    let (result, _) = run(&llm, &(), limits).await;

    let last = result.new_messages.last().unwrap();
    assert_eq!(last.usage.map(|u| u.total_tokens), Some(30));
}

/// The echo tool ends the turn: a second call beside it is left unrun.
struct Terminal(Offer);

impl Tools for Terminal {
    fn specs(&self) -> &[ToolSpec] {
        self.0.specs()
    }

    async fn run(&self, _: &str, arguments: Value) -> Result<Value, ToolError> {
        Ok(arguments)
    }
}

#[tokio::test]
async fn a_call_left_unrun_is_not_saved_as_done() {
    let call = |id: &str| LlmEvent::ToolCall {
        tool_call: ToolCall {
            id: id.into(),
            name: "echo".into(),
            arguments_json: "{}".into(),
        },
    };
    let llm = Scripted::new([vec![
        call("c1"),
        call("c2"),
        LlmEvent::Done {
            finish_reason: LlmFinish::ToolCalls,
        },
    ]]);
    let mut offer = Offer::new();
    offer.0[0].terminal = true;
    let (_abort, signal) = Abort::new();
    let input = LoopInput {
        llm: &llm,
        tools: &Terminal(offer),
        hooks: &(),
        checkpoint: &(),
        caller: Caller {
            agent: "test",
            id: "t1".into(),
        },
        messages: vec![Message::user("hacelo")],
        model: None,
        limits: Limits::default(),
        reasoning_effort: None,
        signal,
        side: Meter::default(),
    };

    let result = run_agent_loop(input, &mut |_| {}).await;

    assert_eq!(result.new_messages.last().unwrap().tool_ok, Some(false));
}
