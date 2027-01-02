//! `deepseek-client.ts` against `prdm_agent::deepseek`.

use std::time::Duration;

use prdm_agent::deepseek::DeepSeek;
use prdm_agent::{
    Abort, AbortReason, ChatRequest, Llm, LlmEvent, Message, ReasoningEffort, ToolDefinition,
};
use serde_json::{json, Value};

use super::*;

struct Side {
    events: Vec<Value>,
    requests: Vec<Value>,
}

fn assert_same(name: &str, node: &Side, rust: &Side) {
    assert_eq!(node.events, rust.events, "{name}: events");
    let sent = |side: &Side| side.requests.iter().map(wire).collect::<Vec<_>>();
    assert_eq!(sent(node), sent(rust), "{name}: requests");
}

async fn rust_events(llm: &DeepSeek, input: &Value, abort: &Value) -> Vec<Value> {
    let messages: Vec<Message> =
        serde_json::from_value(input["messages"].clone()).expect("messages");
    let tools: Vec<ToolDefinition> = serde_json::from_value(input["tools"].clone()).expect("tools");
    let request = ChatRequest {
        messages: &messages,
        tools: &tools,
        max_tokens: input["maxTokens"].as_u64().expect("maxTokens"),
        reasoning_effort: (input["reasoningEffort"] == "max").then_some(ReasoningEffort::Max),
        phase: None,
        attempt: 1,
    };
    let (trigger, signal) = Abort::new();
    let after = abort["afterEvents"].as_u64();
    if abort["before"] == true {
        trigger.abort(AbortReason::Stopped);
    }
    let mut events = vec![];
    let mut emit = |event| {
        // Newer than the Node client this compares with.
        if matches!(event, LlmEvent::ToolCallStart { .. }) {
            return;
        }
        events.push(json!(event));
        if Some(events.len() as u64) == after {
            trigger.abort(AbortReason::Stopped);
        }
    };
    let chat = llm.stream_chat(request, &signal, &mut emit);
    let timer = async {
        if let Some(ms) = abort["afterMs"].as_u64() {
            tokio::time::sleep(Duration::from_millis(ms)).await;
            trigger.abort(AbortReason::Stopped);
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
    let events = rust_events(&peer.client(), input, abort).await;
    let rust = Side {
        events,
        requests: peer.requests(),
    };
    (node, rust)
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
    // silence and `consumeStream` closes it as a normal one, cut tool call included. The loop checks the
    // signal itself, so it does not show in a turn. This one says `aborted`; both close the connection.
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

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn an_emoji_split_into_two_escapes_across_chunks_is_joined() {
    let mut peer = Peer::start();
    let half = |field: &str, escape: &str| {
        format!("data: {{\"choices\":[{{\"delta\":{{\"{field}\":\"{escape}\"}}}}]}}\n\n")
    };
    let call = |arguments: &str| {
        format!("data: {{\"choices\":[{{\"delta\":{{\"tool_calls\":[{{\"index\":0,\"function\":{{\"arguments\":\"{arguments}\"}}}}]}}}}]}}\n\n")
    };
    let steps = json!([ok(vec![
        half("reasoning_content", "a\\ud83d"),
        half("reasoning_content", "\\ude00"),
        half("content", "\\ud83d"),
        half("content", "\\ude00 y \\ud83d"),
        call("\\\"\\ud83d"),
        call("\\ude00\\\""),
        half("content", "\\ude01"),
    ])]);
    let (node, rust) = both(&mut peer, &steps, &input(), &json!({})).await;
    assert_eq!(rust.events.last().expect("events")["finishReason"], "stop");
    assert_eq!(text_of(&rust.events, "token"), "😀 y 😁");
    assert_eq!(text_of(&rust.events, "reasoning"), "a😀");
    let chars = |events: &[Value]| {
        events
            .iter()
            .filter_map(|e| e["chars"].as_u64())
            .collect::<Vec<_>>()
    };
    assert_eq!(chars(&node.events), chars(&rust.events));
    let arguments = rust
        .events
        .iter()
        .find(|e| e["type"] == "tool_call")
        .expect("a call");
    assert_eq!(arguments["toolCall"]["argumentsJson"], "\"😀\"");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_stream_that_goes_quiet_ends_in_an_error() {
    let mut peer = Peer::start();
    peer.script(&json!([{"chunks": [content("a")], "end": "hang"}]));
    let mut config = peer.config();
    config.idle_timeout = Duration::from_millis(300);
    let llm = DeepSeek::new(config).expect("a client");
    let events = rust_events(&llm, &input(), &json!({})).await;
    assert_eq!(text_of(&events, "token"), "a");
    assert_eq!(events.last().expect("events")["type"], "error");
    assert_eq!(peer.requests()[0]["aborted"], true);
}
