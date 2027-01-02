//! One whole turn with a scripted model and quota and transcript in memory.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

use prdm_agent::{
    begin_turn, sse_frame, BeginError, Caller, ChatRequest, Event, FinishReason, Hooks, Limits,
    Llm, LlmEvent, LlmFinish, Message, Meter, Prepared, Quota, QuotaError, Refused, Role, Signal,
    StoreError, TokenBreakdown, ToolCall, ToolDefinition, ToolError, ToolSpec, Tools, Transcript,
    TurnDeps, Turns, Usage,
};
use serde_json::{json, Value};

/// Each call plays the next list of events; with none left it says nothing until the turn is aborted.
#[derive(Default)]
struct Scripted(Mutex<VecDeque<Vec<LlmEvent>>>);

impl Llm for Scripted {
    async fn stream_chat(
        &self,
        _: ChatRequest<'_>,
        signal: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        let next = self.0.lock().unwrap().pop_front();
        if let Some(events) = next {
            events.into_iter().for_each(emit);
        } else {
            signal.fired().await;
            emit(LlmEvent::Done {
                finish_reason: LlmFinish::Aborted,
            });
        }
    }
}

struct Echo(Vec<ToolSpec>);

impl Echo {
    fn new() -> Self {
        Self(vec![ToolSpec {
            definition: ToolDefinition {
                name: "echo".into(),
                description: "Returns its text.".into(),
                parameters: json!({"type": "object"}),
            },
            writes: false,
            terminal: false,
            max_output_bytes: 100,
        }])
    }
}

impl Tools for Echo {
    fn specs(&self) -> &[ToolSpec] {
        &self.0
    }

    async fn run(&self, _: &str, arguments: Value) -> Result<Value, ToolError> {
        Ok(arguments)
    }
}

struct Route;

impl Hooks for Route {
    fn closing_events(&self, finish: FinishReason) -> Vec<Value> {
        vec![json!({"type": "closing", "how": finish})]
    }
}

#[derive(Default)]
struct Book {
    refuse: Option<QuotaError>,
    broken: bool,
    reconciled: Mutex<Vec<(u64, u64, TokenBreakdown)>>,
    batches: Mutex<Vec<(Vec<Message>, Option<FinishReason>)>>,
}

impl Quota for Book {
    async fn reserve(&self, _: u64) -> Result<(), QuotaError> {
        self.refuse.map_or(Ok(()), Err)
    }

    async fn reconcile(
        &self,
        reserved: u64,
        actual: u64,
        breakdown: TokenBreakdown,
    ) -> Result<(), StoreError> {
        self.reconciled
            .lock()
            .unwrap()
            .push((reserved, actual, breakdown));
        Ok(())
    }
}

impl Transcript for Book {
    async fn append(
        &self,
        messages: &[Message],
        finish: Option<FinishReason>,
    ) -> Result<(), StoreError> {
        // The person's message goes in; what the turn produces does not.
        if self.broken && messages[0].role != Role::User {
            return Err(StoreError("57P01".into()));
        }
        self.batches
            .lock()
            .unwrap()
            .push((messages.to_vec(), finish));
        Ok(())
    }
}

fn prepared() -> Prepared {
    Prepared {
        system_prompt: "sos un agente".into(),
        user_message: "hola".into(),
        opening_events: vec![json!({"type": "plan"})],
        ..Prepared::default()
    }
}

fn answer() -> Vec<LlmEvent> {
    vec![
        LlmEvent::Token {
            text: "Listo.".into(),
        },
        LlmEvent::Usage(Usage {
            total_tokens: 700,
            cache_hit_tokens: Some(60),
            ..Usage::default()
        }),
        LlmEvent::Done {
            finish_reason: LlmFinish::Stop,
        },
    ]
}

fn call_echo() -> Vec<LlmEvent> {
    vec![
        LlmEvent::ToolCall {
            tool_call: ToolCall {
                id: "c1".into(),
                name: "echo".into(),
                arguments_json: "{\"text\":\"a\"}".into(),
            },
        },
        LlmEvent::Usage(Usage {
            total_tokens: 300,
            ..Usage::default()
        }),
        LlmEvent::Done {
            finish_reason: LlmFinish::ToolCalls,
        },
    ]
}

async fn run(llm: &Scripted, book: &Book, signal: Signal) -> (Vec<Value>, FinishReason) {
    let tools = Echo::new();
    let deps = TurnDeps {
        llm,
        tools: &tools,
        hooks: &Route,
        quota: book,
        transcript: book,
        caller: Caller::default(),
        model: Some("deepseek-flash".into()),
        reservation_tokens: 160_000,
        limits: Limits::default(),
        reasoning_effort: None,
        signal,
        side: Meter::default(),
    };
    let ready = begin_turn(deps, async { Ok::<_, ()>(prepared()) })
        .await
        .unwrap_or_else(|_| panic!("the turn begins"));
    let mut events = vec![];
    let outcome = ready
        .run(&mut |event: Event| events.push(json!(event)))
        .await;
    (events, outcome.finish_reason)
}

fn kinds(events: &[Value]) -> Vec<&str> {
    events.iter().map(|e| e["type"].as_str().unwrap()).collect()
}

fn guard_signal(turns: &Turns) -> (prdm_agent::TurnGuard, Signal) {
    let guard = turns.begin("u", "c", "t").expect("free");
    let signal = guard.signal.clone();
    (guard, signal)
}

#[tokio::test]
async fn a_turn_is_streamed_saved_as_it_goes_and_charged() {
    let llm = Scripted(Mutex::new([call_echo(), answer()].into()));
    let book = Book::default();
    let (_guard, signal) = guard_signal(&Turns::default());
    let (events, finish) = run(&llm, &book, signal).await;

    assert_eq!(finish, FinishReason::Stop);
    assert_eq!(
        kinds(&events),
        [
            "plan",
            "message_start",
            "usage",
            "tool_call",
            "tool_result",
            "token",
            "usage",
            "closing",
            "done"
        ]
    );
    let batches = book.batches.lock().unwrap();
    let saved: Vec<_> = batches
        .iter()
        .map(|(messages, finish)| (messages.iter().map(|m| m.role).collect::<Vec<_>>(), *finish))
        .collect();
    assert_eq!(
        saved,
        [
            (vec![Role::User], None),
            (vec![Role::Assistant], None),
            (vec![Role::Tool], None),
            (vec![Role::Assistant], Some(FinishReason::Stop)),
        ]
    );
    let spent = TokenBreakdown {
        cache_hit_tokens: 60,
        ..TokenBreakdown::default()
    };
    assert_eq!(*book.reconciled.lock().unwrap(), [(160_000, 1_000, spent)]);
}

#[tokio::test]
async fn stopping_saves_how_it_ended_and_frees_the_person() {
    let turns = Turns::default();
    let book = Arc::new(Book::default());
    let (guard, signal) = guard_signal(&turns);
    assert_eq!(turns.begin("u", "c", "t2").err(), Some(Refused::Busy));
    let running = tokio::spawn({
        let book = book.clone();
        async move {
            let result = run(&Scripted::default(), &book, signal).await;
            drop(guard);
            result
        }
    });
    tokio::task::yield_now().await;
    assert!(turns.stop("u", "c", "t").await);
    let (events, finish) = running.await.unwrap();

    assert_eq!(finish, FinishReason::Aborted);
    assert_eq!(
        events.last().unwrap(),
        &json!({"type": "done", "finishReason": "aborted"})
    );
    let batches = book.batches.lock().unwrap();
    let (messages, finish) = batches.last().unwrap();
    assert_eq!(
        (messages.as_slice(), *finish),
        (
            [Message::assistant("")].as_slice(),
            Some(FinishReason::Aborted)
        )
    );
    assert!(!turns.busy());
}

#[tokio::test]
async fn a_stop_that_arrives_first_starts_the_turn_stopped() {
    let turns = Turns::default();
    assert!(!turns.stop("u", "c", "t").await);
    let (_guard, signal) = guard_signal(&turns);
    assert!(signal.aborted());
}

#[tokio::test(start_paused = true)]
async fn a_shutdown_interrupts_what_does_not_end_and_the_stream_says_it_is_alive() {
    let turns = Turns::default();
    let (guard, signal) = guard_signal(&turns);
    let running = tokio::spawn(async move {
        let result = run(&Scripted::default(), &Book::default(), signal).await;
        drop(guard);
        result
    });
    tokio::task::yield_now().await;
    turns
        .drain(Duration::from_secs(25), Duration::from_secs(10))
        .await;
    let (events, finish) = running.await.unwrap();

    assert_eq!(finish, FinishReason::Interrupted);
    assert_eq!(events.last().unwrap()["finishReason"], "interrupted");
    let beats: Vec<_> = events
        .iter()
        .filter_map(|e| e["elapsedMs"].as_u64())
        .collect();
    assert_eq!(beats, [10_000, 20_000]);
    assert_eq!(turns.begin("u", "c", "t").err(), Some(Refused::Draining));
}

#[tokio::test]
async fn a_turn_that_cannot_begin_keeps_no_quota() {
    let (llm, tools) = (Scripted::default(), Echo::new());
    for (refuse, expected) in [
        (
            Some(QuotaError::GlobalExceeded),
            BeginError::Quota(QuotaError::GlobalExceeded),
        ),
        (None, BeginError::Prepare("no document")),
    ] {
        let book = Book {
            refuse,
            ..Book::default()
        };
        let (_guard, signal) = guard_signal(&Turns::default());
        let deps = TurnDeps {
            llm: &llm,
            tools: &tools,
            hooks: &(),
            quota: &book,
            transcript: &book,
            caller: Caller::default(),
            model: None,
            reservation_tokens: 1_000,
            limits: Limits::default(),
            reasoning_effort: None,
            signal,
            side: Meter::default(),
        };
        let failed = begin_turn(deps, async { Err("no document") }).await.err();
        assert_eq!(failed, Some(expected));
        let given_back = book
            .reconciled
            .lock()
            .unwrap()
            .iter()
            .map(|r| r.1)
            .collect::<Vec<_>>();
        assert_eq!(given_back, if refuse.is_none() { vec![0] } else { vec![] });
    }
}

#[tokio::test]
async fn a_transcript_that_cannot_be_saved_is_said_on_the_stream() {
    let llm = Scripted(Mutex::new([answer()].into()));
    let book = Book {
        broken: true,
        ..Book::default()
    };
    let (_guard, signal) = guard_signal(&Turns::default());
    let (events, _) = run(&llm, &book, signal).await;
    assert_eq!(events.last().unwrap()["code"], "transcript_not_saved");
    assert_eq!(
        sse_frame(&Event::Done {
            finish_reason: FinishReason::Stop
        }),
        "event: done\ndata: {\"type\":\"done\",\"finishReason\":\"stop\"}\n\n"
    );
}

#[tokio::test]
async fn a_turn_the_provider_failed_is_saved_as_an_error_with_what_was_said() {
    let said = LlmEvent::Token {
        text: "A med".into(),
    };
    let broke = LlmEvent::Error {
        code: "llm_error",
        message: "no disponible",
    };
    for (events, text) in [(vec![said, broke.clone()], "A med"), (vec![broke], "")] {
        let llm = Scripted(Mutex::new([events].into()));
        let book = Book::default();
        let (_guard, signal) = guard_signal(&Turns::default());
        let (events, finish) = run(&llm, &book, signal).await;

        assert_eq!(finish, FinishReason::Error);
        assert_eq!(
            events.last().unwrap(),
            &json!({"type": "done", "finishReason": "error"})
        );
        let batches = book.batches.lock().unwrap();
        let (messages, saved) = batches.last().unwrap();
        assert_eq!(*saved, Some(FinishReason::Error));
        assert_eq!(messages.last().unwrap().content, text);
    }
}

/// Keeps what it was sent.
#[derive(Default)]
struct Sent(Mutex<Vec<Message>>);

impl Llm for Sent {
    async fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        _: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        *self.0.lock().unwrap() = request.messages.to_vec();
        answer().into_iter().for_each(emit);
    }
}

/// A saved edit of `id`, with how it went.
fn edited(id: &str, ok: bool) -> [Message; 2] {
    let text = "x".repeat(600);
    let mut asked = Message::assistant("");
    asked.tool_calls.push(ToolCall {
        id: id.into(),
        name: "edit_draft".into(),
        arguments_json: json!({"summary": "s", "edits": [{"section": "A", "replacement": text}]})
            .to_string(),
    });
    let mut result = Message::new(Role::Tool, "{}");
    result.tool_call_id = Some(id.into());
    result.tool_ok = Some(ok);
    [asked, result]
}

#[tokio::test]
async fn a_saved_edit_that_was_applied_is_resent_without_its_text() {
    let llm = Sent::default();
    let book = Book::default();
    let tools = Echo::new();
    let turns = Turns::default();
    let (_guard, signal) = guard_signal(&turns);
    let deps = TurnDeps {
        llm: &llm,
        tools: &tools,
        hooks: &Route,
        quota: &book,
        transcript: &book,
        caller: Caller::default(),
        model: None,
        reservation_tokens: 160_000,
        limits: Limits::default(),
        reasoning_effort: None,
        signal,
        side: Meter::default(),
    };
    let prior = [edited("ok", true), edited("no", false)].concat();
    let turn = Prepared {
        prior,
        ..prepared()
    };
    let ready = begin_turn(deps, async { Ok::<_, ()>(turn) }).await;
    ready
        .unwrap_or_else(|_| panic!("the turn begins"))
        .run(&mut |_| {})
        .await;

    let sent = llm.0.lock().unwrap();
    let arguments: Vec<Value> = sent
        .iter()
        .flat_map(|m| &m.tool_calls)
        .map(|call| serde_json::from_str(&call.arguments_json).unwrap())
        .collect();
    assert_eq!(
        arguments[0]["edits"][0],
        json!({"section": "A", "omittedFromHistory": {"replacement": 600}})
    );
    assert_eq!(
        arguments[1]["edits"][0]["replacement"]
            .as_str()
            .unwrap()
            .len(),
        600
    );
}
