//! Differential tests (WO-1363): each scenario runs the Node code of `packages/server` and this library
//! against the same scripted fake server (`peer.mjs`) and compares what each one sent and what each one
//! told its caller. No real API and no real key. Needs `node` and the repository's `node_modules`.

mod client;
mod history;
mod loops;

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use prdm_agent::deepseek::{Config, DeepSeek};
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
            .arg("crates/agent/tests/differential/peer.mjs")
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
        let mut config = Config::new(self.hello["apiKey"].as_str().expect("a key"));
        config.base_url = self.hello["baseUrl"].as_str().expect("a url").into();
        config
    }

    fn client(&self) -> DeepSeek {
        DeepSeek::new(self.config()).expect("a client")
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

/// What the provider sees of a request. The fence tags are random on both sides.
fn wire(request: &Value) -> Value {
    let mut body = request["body"].as_str().expect("a body").to_owned();
    for marker in ["tool_result_", "requirements_"] {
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
    }
    json!([
        request["method"],
        request["path"],
        request["authorization"],
        request["contentType"],
        body
    ])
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
