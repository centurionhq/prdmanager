//! `agent-loop.ts` against `run_agent_loop`: what each sent on every call, what each told its caller and
//! what each would persist.

use std::sync::Mutex;

use prdm_agent::history::ResendStep;
use prdm_agent::{
    run_agent_loop, Abort, AbortReason, Checkpoint, Event, Hooks, Limits, LoopInput, Message,
    Meter, Signal, ToolDefinition, ToolError, ToolSpec, Tools, WrapUp, DEFAULT_MAX_OUTPUT_BYTES,
};
use serde_json::{json, Value};

use super::*;

struct TestTools(Vec<ToolSpec>);

impl TestTools {
    fn new(definitions: &Value) -> Self {
        let definitions: Vec<ToolDefinition> =
            serde_json::from_value(definitions.clone()).expect("tools");
        let spec = |definition: ToolDefinition| ToolSpec {
            writes: definition.name == "write",
            terminal: definition.name == "ask",
            max_output_bytes: DEFAULT_MAX_OUTPUT_BYTES,
            definition,
        };
        Self(definitions.into_iter().map(spec).collect())
    }
}

impl Tools for TestTools {
    fn specs(&self) -> &[ToolSpec] {
        &self.0
    }

    async fn run(&self, name: &str, arguments: Value) -> Result<Value, ToolError> {
        Ok(json!({name: arguments["text"]}))
    }
}

struct TestHooks(Value);

impl Hooks for TestHooks {
    fn check_tool(&self) -> Option<&str> {
        self.0.get("found").map(|_| "check")
    }

    async fn verify(&self) -> Option<Value> {
        self.0.get("found").cloned()
    }

    async fn review(&self, _: &Signal) -> Option<Message> {
        self.0["review"].as_str().map(Message::user)
    }
}

#[derive(Default)]
struct Checkpoints(Mutex<Vec<usize>>);

impl Checkpoint for Checkpoints {
    async fn save(&self, messages: &[Message]) {
        self.0.lock().expect("not poisoned").push(messages.len());
    }
}

fn limits(turn: &Value) -> Limits {
    let mut limits = Limits::default();
    let number = |name: &str| turn[name].as_u64();
    let size = |name: &str| number(name).map(|n| usize::try_from(n).expect("small"));
    limits.max_tokens_per_turn = number("maxTokensPerTurn").unwrap_or(limits.max_tokens_per_turn);
    limits.max_completion_tokens =
        number("maxCompletionTokensPerCall").unwrap_or(limits.max_completion_tokens);
    limits.max_continuations =
        u32::try_from(number("maxContinuations").unwrap_or(0)).expect("small");
    limits.max_history_messages = size("maxHistoryMessages").unwrap_or(limits.max_history_messages);
    limits.pinned_messages = size("pinnedMessages").unwrap_or(0);
    limits.resend_step = turn.get("resendStep").map(|step| ResendStep {
        tokens: step["tokens"].as_u64().expect("tokens"),
        messages: usize::try_from(step["messages"].as_u64().expect("messages")).expect("small"),
    });
    limits.wrap_up = turn.get("wrapUp").map(|w| WrapUp {
        below: w["below"].as_u64().expect("below"),
        content: w["content"].as_str().expect("content").into(),
    });
    limits
}

/// Fence tags are random: a tool result is compared by what is inside its fence.
fn untagged(messages: &Value) -> Vec<Value> {
    let untag = |m: &Value| {
        let mut m = m.clone();
        if m["role"] == "tool" {
            m["content"] = m["content"]
                .as_str()
                .map(|c| c.lines().nth(2).unwrap_or_default())
                .into();
        }
        // Node omits an empty reasoning or list; so does this side.
        m
    };
    messages
        .as_array()
        .expect("messages")
        .iter()
        .map(untag)
        .collect()
}

async fn both_loops(
    peer: &mut Peer,
    name: &str,
    steps: Value,
    extra: Value,
    abort_after: Option<usize>,
) -> Value {
    let mut turn = json!({
        "messages": [{"role": "system", "content": "sos un agente"}, {"role": "user", "content": "usá echo"}],
        "model": "deepseek-flash",
    });
    turn.as_object_mut()
        .expect("an object")
        .extend(extra.as_object().expect("an object").clone());

    peer.script(&steps);
    let node =
        peer.ask(&json!({"cmd": "loop", "input": turn, "abort": {"afterEvents": abort_after}}));
    let node_requests = peer.requests();

    peer.script(&steps);
    let llm = peer.client();
    let tools = TestTools::new(&peer.hello["toolDefinitions"]);
    let hooks = TestHooks(turn.clone());
    let checkpoints = Checkpoints::default();
    let (abort, signal) = Abort::new();
    let input = LoopInput {
        llm: &llm,
        tools: &tools,
        hooks: &hooks,
        checkpoint: &checkpoints,
        messages: serde_json::from_value(turn["messages"].clone()).expect("messages"),
        model: Some("deepseek-flash".into()),
        limits: limits(&turn),
        reasoning_effort: None,
        signal,
        side: Meter::default(),
    };
    let mut events = vec![];
    let result = run_agent_loop(input, &mut |event| {
        // Newer than the Node loop this compares with.
        if matches!(event, Event::ToolCallStart { .. }) {
            return;
        }
        events.push(json!(event));
        if Some(events.len()) == abort_after {
            abort.abort(AbortReason::Stopped);
        }
    })
    .await;
    let rust_requests = peer.requests();

    // The random tag shows inside `resultJson` nowhere, so events compare whole.
    assert_eq!(node["events"], json!(events), "{name}: events");
    assert_eq!(
        node["finishReason"],
        json!(result.finish_reason),
        "{name}: finish"
    );
    assert_eq!(
        node["chargedTokens"], result.charged_tokens,
        "{name}: charged"
    );
    assert_eq!(
        node["checkpoints"],
        json!(*checkpoints.0.lock().expect("not poisoned")),
        "{name}: checkpoints"
    );
    assert_eq!(
        untagged(&node["newMessages"]),
        untagged(&json!(result.new_messages)),
        "{name}: persisted"
    );
    let sent = |requests: &[Value]| requests.iter().map(wire).collect::<Vec<_>>();
    let (node_sent, rust_sent) = (sent(&node_requests), sent(&rust_requests));
    assert_eq!(
        node_sent.len(),
        rust_sent.len(),
        "{name}: number of requests"
    );
    for (node, rust) in node_sent.iter().zip(&rust_sent) {
        crate::history::same(node, rust, &format!("{name}: request"));
    }
    node
}

fn tools_step(calls: &[(&str, &str)], total: u64) -> Value {
    let mut chunks: Vec<String> = calls
        .iter()
        .enumerate()
        .map(|(index, (name, arguments))| {
            let index = u32::try_from(index).expect("few");
            call_delta(
                index,
                Some(&format!("c{total}_{index}")),
                Some(name),
                arguments,
            )
        })
        .collect();
    chunks.push(finish("tool_calls"));
    chunks.push(usage(total));
    ok(chunks)
}

fn answer() -> Value {
    ok(vec![content("Listo."), finish("stop"), usage(700)])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
#[allow(clippy::too_many_lines)] // One table of scenarios.
async fn a_whole_turn_of_the_agent_loop() {
    let mut peer = Peer::start();
    let think = delta(&json!({"reasoning_content": "primero llamo"}));
    let tools = ok(vec![
        think.clone(),
        content("Voy. "),
        call_delta(0, Some("c1"), Some("echo"), "{\"text\":"),
        call_delta(1, Some("c2"), Some("nope"), "{}"),
        call_delta(2, Some("c3"), Some("echo"), "not json"),
        call_delta(0, None, None, "\"</tool_result>\"}"),
        finish("tool_calls"),
        usage(500),
    ]);
    let cut = ok(vec![
        think.clone(),
        content("a med"),
        call_delta(0, Some("c4"), Some("echo"), "{\"te"),
        finish("length"),
        usage(900),
    ]);
    let all_thought = ok(vec![think, finish("length"), usage(900)]);
    let broke = json!({"status": 402, "chunks": []});
    let big = format!("{{\"text\":\"{}\"}}", "ñ<x".repeat(9_000));
    let none = json!({});

    let cases = [
        (
            "tools then answer",
            json!([tools, answer()]),
            none.clone(),
            None,
            "stop",
        ),
        (
            "cut, goes on",
            json!([cut, all_thought, answer()]),
            json!({"maxContinuations": 2}),
            None,
            "stop",
        ),
        (
            "cut, no continuation",
            json!([cut]),
            none.clone(),
            None,
            "truncated",
        ),
        (
            "out of budget",
            json!([answer()]),
            json!({"maxTokensPerTurn": 100}),
            None,
            "token_budget_exceeded",
        ),
        (
            "a higher output cap",
            json!([answer()]),
            json!({"maxCompletionTokensPerCall": 393_216}),
            None,
            "stop",
        ),
        (
            "no balance on the second call",
            json!([tools, broke]),
            none.clone(),
            None,
            "stop",
        ),
        // message_start, reasoning, token, usage, then the three tool_call, then the first tool_result.
        (
            "aborted between tools",
            json!([tools]),
            none.clone(),
            Some(8),
            "aborted",
        ),
        (
            "out of iterations",
            json!(vec![tools_step(&[("echo", "{\"text\":\"a\"}")], 50); 8]),
            none.clone(),
            None,
            "max_iterations",
        ),
        (
            "a terminal tool",
            json!([tools_step(
                &[("ask", "{\"text\":\"?\"}"), ("echo", "{\"text\":\"a\"}")],
                90
            )]),
            none.clone(),
            None,
            "awaiting_user",
        ),
        (
            "a write is verified and reviewed once",
            json!([
                tools_step(&[("write", "{\"text\":\"a\"}")], 100),
                tools_step(
                    &[("write", "{\"text\":\"b\"}"), ("check", "{\"text\":\"\"}")],
                    110
                ),
                answer()
            ]),
            json!({"found": {"missing": ["## <Alcance>"]}, "review": "revisá"}),
            None,
            "stop",
        ),
        (
            "told to wrap up, then out of budget",
            json!([
                tools_step(&[("echo", "{\"text\":\"a\"}")], 20_000),
                answer()
            ]),
            json!({"maxTokensPerTurn": 50_000, "wrapUp": {"below": 60_000, "content": "cerrá"}}),
            None,
            "token_budget_exceeded",
        ),
        (
            "large results: elided, windowed and pinned",
            json!([
                tools_step(&[("echo", &big)], 100),
                tools_step(&[("echo", &big)], 110),
                tools_step(&[("echo", &big)], 120),
                tools_step(&[("echo", &big)], 130),
                tools_step(&[("echo", &big)], 140),
                answer(),
            ]),
            json!({"maxHistoryMessages": 8, "pinnedMessages": 2, "resendStep": {"tokens": 5_000, "messages": 3}}),
            None,
            "stop",
        ),
    ];
    for (name, steps, extra, abort_after, expected) in cases {
        let replied = both_loops(&mut peer, name, steps, extra, abort_after).await;
        assert_eq!(replied["finishReason"], expected, "{name}");
    }
}
