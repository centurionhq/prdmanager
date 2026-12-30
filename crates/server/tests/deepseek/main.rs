//! WO-1359, go/no-go: can Rust do what the `DeepSeek` client and the agent loop of `packages/server` do on
//! the wire? Each scenario runs the Node code and the Rust prototype against the same scripted fake
//! server (`peer.mjs`) and compares what each one sent and what each one told its caller.
//! No real API and no real key. Needs `node` and the repository's `node_modules` (`npm ci`).

mod agent;
mod client;

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::Duration;

use client::{stream_chat, Abort, Config};
use serde_json::{json, Value};

struct Peer {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    hello: Value,
}

impl Peer {
    fn start() -> Self {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        let mut child = Command::new("node")
            .args(["--import", "tsx", "--conditions=@prdm/source"])
            .arg("crates/server/tests/deepseek/peer.mjs")
            .current_dir(root)
            .env_remove("OPENAI_LOG")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("node is on the PATH");
        let stdin = child.stdin.take().expect("piped");
        let stdout = BufReader::new(child.stdout.take().expect("piped"));
        let mut peer = Self {
            child,
            stdin,
            stdout,
            hello: Value::Null,
        };
        peer.hello = peer.ask(&json!({"cmd": "hello"}));
        peer
    }

    fn ask(&mut self, command: &Value) -> Value {
        writeln!(self.stdin, "{command}").expect("node reads the command");
        let mut line = String::new();
        self.stdout.read_line(&mut line).expect("node replies");
        serde_json::from_str(&line).expect("the Node peer failed (is `npm ci` done?)")
    }

    fn config(&self) -> Config {
        Config {
            base_url: self.hello["baseUrl"].as_str().expect("a url").into(),
            api_key: self.hello["apiKey"].as_str().expect("a key").into(),
            model: "deepseek-flash".into(),
            idle_timeout: Duration::from_secs(300),
        }
    }

    fn script(&mut self, steps: &Value) {
        self.ask(&json!({"cmd": "script", "steps": steps}));
    }

    fn requests(&mut self) -> Vec<Value> {
        self.ask(&json!({"cmd": "taken"}))["requests"]
            .as_array()
            .expect("a list")
            .clone()
    }
}

impl Drop for Peer {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Side {
    events: Vec<Value>,
    requests: Vec<Value>,
}

async fn rust_events(config: &Config, input: &Value, abort: &Value) -> Vec<Value> {
    let (trigger, signal) = Abort::new();
    let after = abort["afterEvents"].as_u64();
    if abort["before"] == true {
        trigger.abort();
    }
    let mut events = vec![];
    let mut emit = |event| {
        events.push(event);
        if Some(events.len() as u64) == after {
            trigger.abort();
        }
    };
    let chat = stream_chat(config, input, &signal, &mut emit);
    let timer = async {
        if let Some(ms) = abort["afterMs"].as_u64() {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            trigger.abort();
        }
        std::future::pending::<()>().await;
    };
    tokio::select! {
        () = chat => {}
        () = timer => {}
    }
    events
}

/// The Node client first, then the Rust one, each against a fresh copy of the script.
async fn both(peer: &mut Peer, steps: &Value, input: &Value, abort: &Value) -> (Side, Side) {
    peer.script(steps);
    let reply = peer.ask(&json!({"cmd": "chat", "input": input, "abort": abort}));
    let node = Side {
        events: reply["events"].as_array().expect("events").clone(),
        requests: peer.requests(),
    };
    peer.script(steps);
    let events = rust_events(&peer.config(), input, abort).await;
    let rust = Side {
        events,
        requests: peer.requests(),
    };
    (node, rust)
}

/// What the provider sees of a request. The fence tags are random on both sides.
fn wire(request: &Value) -> Value {
    let mut body = request["body"].as_str().expect("a body").to_owned();
    let marker = "tool_result_";
    let mut from = 0;
    while let Some(at) = body[from..].find(marker) {
        let start = from + at + marker.len();
        let hex = body[start..]
            .chars()
            .take_while(char::is_ascii_hexdigit)
            .count();
        if hex == 8 {
            body.replace_range(start..start + hex, "TAG");
        }
        from = start;
    }
    json!([
        request["method"],
        request["path"],
        request["authorization"],
        request["contentType"],
        body
    ])
}

fn assert_same(name: &str, node: &Side, rust: &Side) {
    assert_eq!(node.events, rust.events, "{name}: events");
    let sent = |side: &Side| side.requests.iter().map(wire).collect::<Vec<_>>();
    assert_eq!(sent(node), sent(rust), "{name}: requests");
}

fn data(chunk: &Value) -> String {
    format!("data: {chunk}\n\n")
}

fn delta(delta: &Value) -> String {
    data(&json!({"choices": [{"index": 0, "delta": delta, "finish_reason": null}]}))
}

fn content(text: &str) -> String {
    delta(&json!({"content": text}))
}

fn finish(reason: &str) -> String {
    data(&json!({"choices": [{"index": 0, "delta": {}, "finish_reason": reason}]}))
}

fn call_delta(index: u32, id: Option<&str>, name: Option<&str>, arguments: &str) -> String {
    let mut call = json!({"index": index, "function": {"arguments": arguments}});
    if let (Some(id), Some(name)) = (id, name) {
        call["id"] = json!(id);
        call["function"]["name"] = json!(name);
    }
    delta(&json!({"tool_calls": [call]}))
}

const DONE: &str = "data: [DONE]\n\n";

/// One answer: these chunks, then `[DONE]`.
fn ok(mut chunks: Vec<String>) -> Value {
    chunks.push(DONE.into());
    json!({"chunks": chunks})
}

fn usage(total: u64) -> String {
    data(&json!({"choices": [], "usage": {
        "prompt_tokens": total - 20, "completion_tokens": 20, "total_tokens": total,
        "prompt_cache_hit_tokens": 60, "prompt_cache_miss_tokens": 40,
        "completion_tokens_details": {"reasoning_tokens": 12},
    }}))
}

fn input() -> Value {
    json!({
        "messages": [{"role": "system", "content": "sos un agente"}, {"role": "user", "content": "editá el doc"}],
        "tools": [{"name": "echo", "description": "d", "parameters": {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}}],
        "maxTokens": 512,
    })
}

fn text_of(events: &[Value], kind: &str) -> String {
    events
        .iter()
        .filter(|e| e["type"] == kind)
        .filter_map(|e| e["text"].as_str())
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_request_is_byte_for_byte_the_same() {
    let mut peer = Peer::start();
    let steps = json!([ok(vec![content("ok"), finish("stop")])]);
    let history = json!([
        {"role": "system", "content": "línea\n\"comillas\" \\ \t \u{1} \u{2028} 😀 </x>"},
        {"role": "user", "content": "mirá", "images": [{"mediaType": "image/png", "base64": "QUJD"}]},
        {"role": "assistant", "content": "", "reasoningContent": "primero leo", "toolCalls": [
            {"id": "c1", "name": "echo", "argumentsJson": "{\"text\":\"a\"}"},
            {"id": "c2", "name": "echo", "argumentsJson": "{}"},
        ]},
        {"role": "tool", "content": "uno", "toolCallId": "c1", "name": "echo"},
        {"role": "tool", "content": "dos", "toolCallId": "c2", "name": "echo"},
        {"role": "assistant", "content": "listo", "toolCalls": []},
        {"role": "user", "content": "gracias", "images": []},
    ]);
    let mut full = input();
    full["messages"] = history;
    full["reasoningEffort"] = json!("max");
    let mut bare = input();
    bare["tools"] = json!([]);
    for (name, request) in [("full", full), ("no tools", bare)] {
        let (node, rust) = both(&mut peer, &steps, &request, &json!({})).await;
        assert_same(name, &node, &rust);
        assert_eq!(rust.requests.len(), 1, "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn streaming_reasoning_tool_calls_usage_and_the_markup_filter() {
    let mut peer = Peer::start();
    let interleaved = vec![
        call_delta(0, Some("call_a"), Some("echo"), ""),
        call_delta(1, Some("call_b"), Some("echo"), "{\"te"),
        call_delta(0, None, None, "{\"text\":\"ñ"),
        call_delta(1, None, None, "xt\":\"b\"}"),
        call_delta(0, None, None, "😀\"}"),
        finish("tool_calls"),
        usage(120),
    ];
    let cases = [
        (
            "tokens, usage",
            vec![
                content("Hol"),
                content("a"),
                content(""),
                finish("stop"),
                usage(30),
            ],
        ),
        (
            "reasoning",
            vec![
                delta(&json!({"reasoning_content": "pienso 😀 mañana", "content": null})),
                delta(&json!({"reasoning_content": "", "content": "ya"})),
                finish("stop"),
            ],
        ),
        ("interleaved tool calls", interleaved),
        (
            "cut by length",
            vec![
                content("a med"),
                call_delta(0, Some("c"), Some("echo"), "{\"text"),
                finish("length"),
            ],
        ),
        (
            "unknown finish reason",
            vec![content("x"), finish("content_filter")],
        ),
        (
            "markup after prose",
            vec![
                content("Averigüé. <\u{ff5c}\u{ff5c}DSML\u{ff5c}\u{ff5c} invoke>"),
                content("más"),
                finish("stop"),
            ],
        ),
        (
            "markup split in two",
            vec![
                content("respuesta<"),
                content("\u{ff5c}"),
                content("\u{ff5c}DSML>"),
                finish("stop"),
            ],
        ),
        (
            "a false alarm",
            vec![
                content("a <"),
                content("\u{ff5c}b> <Button> <"),
                finish("stop"),
            ],
        ),
        (
            "markup then a real call",
            vec![
                content("<\u{ff5c}\u{ff5c}x"),
                call_delta(0, Some("c"), Some("echo"), "{}"),
                finish("tool_calls"),
            ],
        ),
        ("ends with no finish reason", vec![content("sin fin<")]),
    ];
    for (name, chunks) in cases {
        let (node, rust) = both(&mut peer, &json!([ok(chunks)]), &input(), &json!({})).await;
        assert_same(name, &node, &rust);
        assert_eq!(
            rust.events.last().expect("events")["type"],
            "done",
            "{name}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_shape_of_the_sse_stream() {
    let mut peer = Peer::start();
    let answer = [
        content("año 😀 <Button>"),
        ": keep-alive\n\n".into(),
        finish("stop"),
        usage(30),
        DONE.into(),
    ];
    let crlf: Vec<String> = answer.iter().map(|c| c.replace('\n', "\r\n")).collect();
    let cr: Vec<String> = answer.iter().map(|c| c.replace('\n', "\r")).collect();
    let cases = [
        // Cuts inside UTF-8 characters, field names and line endings.
        (
            "one byte at a time",
            json!({"chunks": answer, "splitBytes": 1}),
        ),
        (
            "seven bytes at a time",
            json!({"chunks": crlf, "splitBytes": 7}),
        ),
        ("cr only", json!({"chunks": cr})),
        (
            "data on two lines",
            ok(vec![
                "data: {\"choices\":\ndata:[{\"delta\":{\"content\":\"x\"}}]}\n\n".into(),
            ]),
        ),
        (
            "nothing after DONE counts",
            json!({"chunks": [content("a"), DONE, content("b")]}),
        ),
        ("no DONE", json!({"chunks": [content("a"), finish("stop")]})),
        (
            "an unterminated event is dropped",
            json!({"chunks": [content("a"), "data: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}"]}),
        ),
        (
            "200 that is not SSE",
            json!({"chunks": ["{\"ok\":true}"], "headers": {"content-type": "application/json"}}),
        ),
    ];
    for (name, step) in cases {
        let (node, rust) = both(&mut peer, &json!([step]), &input(), &json!({})).await;
        assert_same(name, &node, &rust);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn errors_and_retries() {
    let mut peer = Peer::start();
    let fine = ok(vec![content("ok"), finish("stop")]);
    let status = |code: u16, headers: Value| json!({"status": code, "headers": headers, "chunks": ["{\"error\":{\"message\":\"detalle del proveedor\"}}"]});
    let plain = |code| status(code, json!({}));
    let soon = |code| status(code, json!({"retry-after-ms": "20"}));
    // (name, script, requests each side must make)
    let cases = [
        ("400", json!([plain(400)]), 1),
        ("401", json!([plain(401)]), 1),
        ("402", json!([plain(402)]), 1),
        ("404", json!([plain(404)]), 1),
        ("422", json!([plain(422)]), 1),
        ("408 then ok", json!([soon(408), fine]), 2),
        ("409 then ok", json!([soon(409), fine]), 2),
        ("429 then ok", json!([soon(429), fine]), 2),
        ("500 then ok", json!([plain(500), fine]), 2),
        ("503 twice", json!([soon(503), soon(503)]), 2),
        ("503 then 402", json!([soon(503), plain(402)]), 2),
        (
            "the server says not to retry",
            json!([status(503, json!({"x-should-retry": "false"}))]),
            1,
        ),
        (
            "the server says to retry",
            json!([
                status(
                    400,
                    json!({"x-should-retry": "true", "retry-after-ms": "20"})
                ),
                fine
            ]),
            2,
        ),
        (
            "a retry-after too long is ignored",
            json!([status(429, json!({"retry-after": "3600"})), fine]),
            2,
        ),
        (
            "a retry-after date gone by",
            json!([
                status(429, json!({"retry-after": "Wed, 21 Oct 2015 07:28:00 GMT"})),
                fine
            ]),
            2,
        ),
        (
            "connection lost before the answer",
            json!([{"end": "refuse"}, fine]),
            2,
        ),
        (
            "connection lost twice",
            json!([{"end": "refuse"}, {"end": "refuse"}]),
            2,
        ),
        (
            "connection lost half way",
            json!([{"chunks": [content("a medias")], "end": "destroy"}, fine]),
            1,
        ),
        (
            "error inside the stream",
            json!([
                ok(vec![
                    content("a"),
                    data(&json!({"error": {"message": "x"}}))
                ]),
                fine
            ]),
            1,
        ),
        (
            "event: error",
            json!([{"chunks": ["event: error\ndata: {\"message\":\"x\"}\n\n"]}]),
            1,
        ),
        (
            "malformed JSON",
            json!([{"chunks": [content("a"), "data: {\"choices\":[\n\n"]}]),
            1,
        ),
        (
            "a chunk without choices",
            json!([ok(vec![data(&json!({"id": "x"}))])]),
            1,
        ),
    ];
    for (name, steps, requests) in cases {
        let (node, rust) = both(&mut peer, &steps, &input(), &json!({})).await;
        assert_same(name, &node, &rust);
        assert_eq!(rust.requests.len(), requests, "{name}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn how_long_a_retry_waits() {
    let mut peer = Peer::start();
    let fine = ok(vec![finish("stop")]);
    // (headers, least and most milliseconds between the two requests)
    let cases = [
        (json!({"retry-after-ms": "300"}), 290, 600),
        (json!({"retry-after": "1"}), 990, 1500),
        (json!({}), 370, 800),
    ];
    for (headers, least, most) in cases {
        let steps = json!([{"status": 429, "headers": headers, "chunks": []}, fine]);
        let (node, rust) = both(&mut peer, &steps, &input(), &json!({})).await;
        for (side, requests) in [("node", node.requests), ("rust", rust.requests)] {
            let gap =
                requests[1]["at"].as_u64().expect("ms") - requests[0]["at"].as_u64().expect("ms");
            // Generous above: the machine that runs the hooks is busy.
            assert!(
                gap >= least && gap < most + 2000,
                "{side} {headers}: {gap} ms"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn cancellation() {
    let mut peer = Peer::start();
    let hang = json!([{"chunks": [content("uno"), content("dos")], "end": "hang"}]);
    let aborted = json!({"type": "done", "finishReason": "aborted"});

    for (name, steps, abort, requests) in [
        ("before the call", hang.clone(), json!({"before": true}), 0),
        (
            "waiting for the headers",
            json!([{"end": "silent"}]),
            json!({"afterMs": 150}),
            1,
        ),
        (
            "waiting before a retry",
            json!([{"status": 503, "headers": {"retry-after-ms": "600"}}]),
            json!({"afterMs": 150}),
            1,
        ),
    ] {
        let (node, rust) = both(&mut peer, &steps, &input(), &abort).await;
        assert_eq!(node.events, rust.events, "{name}: events");
        assert_eq!(rust.events, std::slice::from_ref(&aborted), "{name}");
        assert_eq!(
            (node.requests.len(), rust.requests.len()),
            (requests, requests),
            "{name}"
        );
    }

    // Half way through the answer the Node client does not say `aborted`: the SDK ends the stream in
    // silence and `consumeStream` closes it as a normal one. The loop checks the signal itself, so it
    // does not show in a turn. The prototype says `aborted`; both close the connection.
    let half = json!([{"chunks": [content("uno"), call_delta(0, Some("c"), Some("echo"), "{\"te")], "end": "hang"}]);
    let (node, rust) = both(&mut peer, &half, &input(), &json!({"afterMs": 300})).await;
    let token = json!({"type": "token", "text": "uno"});
    let cut_call = json!({"type": "tool_call", "toolCall": {"id": "c", "name": "echo", "argumentsJson": "{\"te"}});
    assert_eq!(
        node.events,
        [
            token.clone(),
            cut_call,
            json!({"type": "done", "finishReason": "stop"})
        ]
    );
    assert_eq!(rust.events, [token, aborted]);
    assert_eq!(
        node.requests[0]["aborted"], true,
        "node closes the connection"
    );
    assert_eq!(
        rust.requests[0]["aborted"], true,
        "rust closes the connection"
    );
}

/// Where the prototype does not do what Node does, and what a real implementation has to decide.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn an_emoji_split_into_two_escapes_across_chunks_breaks_serde_json() {
    let mut peer = Peer::start();
    let half = |escape: &str| {
        format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{escape}\"}}}}]}}\n\n")
    };
    let steps = json!([ok(vec![half("\\ud83d"), half("\\ude00")])]);
    let (node, rust) = both(&mut peer, &steps, &input(), &json!({})).await;
    assert_eq!(node.events.last().expect("events")["finishReason"], "stop");
    assert_eq!(
        text_of(&node.events, "token"),
        "lone surrogate d83dlone surrogate de00",
        "node hands on the two halves, which join again in a JavaScript string"
    );
    assert_eq!(rust.events.len(), 1);
    assert_eq!(
        rust.events[0]["type"], "error",
        "rust refuses a lone surrogate"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_stream_that_goes_quiet_ends_in_an_error() {
    let mut peer = Peer::start();
    peer.script(&json!([{"chunks": [content("a")], "end": "hang"}]));
    let mut config = peer.config();
    config.idle_timeout = Duration::from_millis(300);
    let events = rust_events(&config, &input(), &json!({})).await;
    assert_eq!(text_of(&events, "token"), "a");
    assert_eq!(events.last().expect("events")["type"], "error");
    assert_eq!(peer.requests()[0]["aborted"], true);
}

/// The Node loop and the Rust one over the same script: what each sent on every call, what each told its
/// caller and what each would persist.
async fn both_loops(
    peer: &mut Peer,
    name: &str,
    steps: Value,
    extra: Value,
    abort_after: Option<usize>,
) -> &'static str {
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
    turn["toolDefinitions"] = peer.hello["toolDefinitions"].clone();
    let rust = agent::run(&peer.config(), &turn, abort_after).await;
    let rust_requests = peer.requests();

    let untagged = |messages: &Value| {
        messages
            .as_array()
            .expect("messages")
            .iter()
            .map(|m| {
                let mut m = m.clone();
                if m["role"] == "tool" {
                    m["content"] = m["content"]
                        .as_str()
                        .map(|c| c.lines().nth(2).unwrap_or_default())
                        .into();
                }
                m
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(node["events"], json!(rust.events), "{name}: events");
    assert_eq!(node["finishReason"], rust.finish_reason, "{name}: finish");
    assert_eq!(
        untagged(&node["newMessages"]),
        untagged(&json!(rust.new_messages)),
        "{name}: persisted"
    );
    let sent = |requests: &[Value]| requests.iter().map(wire).collect::<Vec<_>>();
    assert_eq!(
        sent(&node_requests),
        sent(&rust_requests),
        "{name}: requests"
    );
    rust.finish_reason
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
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
    let answer = ok(vec![content("Listo."), finish("stop"), usage(700)]);
    let cut = ok(vec![
        think.clone(),
        content("a med"),
        call_delta(0, Some("c4"), Some("echo"), "{\"te"),
        finish("length"),
        usage(900),
    ]);
    let all_thought = ok(vec![think, finish("length"), usage(900)]);
    let broke = json!({"status": 402, "chunks": []});
    let none = json!({});

    let cases = [
        (
            "tools then answer",
            json!([tools, answer]),
            none.clone(),
            None,
            "stop",
        ),
        (
            "cut, goes on",
            json!([cut, all_thought, answer]),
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
            json!([answer]),
            json!({"maxTokensPerTurn": 100}),
            None,
            "token_budget_exceeded",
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
    ];
    for (name, steps, extra, abort_after, expected) in cases {
        let finish = both_loops(&mut peer, name, steps, extra, abort_after).await;
        assert_eq!(finish, expected, "{name}");
    }
}
