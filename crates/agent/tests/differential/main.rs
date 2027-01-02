//! Differential tests (WO-1363): each scenario runs this library against a scripted fake server (`peer.mjs`)
//! and compares what it sent and what it told its caller with what the Node agent did in the same scenario,
//! recorded in `recorded.json` before it was deleted (WO-1367). No real API and no real key. Needs `node`.

mod client;
mod history;
mod loops;

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use prdm_agent::deepseek::{Config, DeepSeek};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

struct Peer {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    hello: Value,
    /// What Node answered in this test, in order.
    recorded: VecDeque<Value>,
    /// The last call was Node's, so the next requests asked for are too.
    node_turn: bool,
}

impl Peer {
    fn start() -> Self {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
        let mut child = Command::new("node")
            .arg("crates/agent/tests/differential/peer.mjs")
            .current_dir(root)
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
            recorded: recorded(),
            node_turn: false,
        };
        peer.hello = peer.send(&json!({"cmd": "hello"}));
        peer.hello["toolDefinitions"] = peer.next();
        peer
    }

    fn next(&mut self) -> Value {
        self.recorded.pop_front().expect("a recorded answer")
    }

    /// The Node calls are answered from the record; the rest goes to the fake server.
    fn ask(&mut self, command: &Value) -> Value {
        match command["cmd"].as_str() {
            Some("chat" | "loop") => {
                self.node_turn = true;
                self.next()
            }
            Some("taken") if std::mem::take(&mut self.node_turn) => self.next(),
            _ => self.send(command),
        }
    }

    fn send(&mut self, command: &Value) -> Value {
        writeln!(self.stdin, "{command}").expect("node reads the command");
        let mut line = String::new();
        self.stdout.read_line(&mut line).expect("node replies");
        serde_json::from_str(&line).expect("the fake server failed")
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

/// The answers recorded for the running test.
fn recorded() -> VecDeque<Value> {
    let all: Value = serde_json::from_str(include_str!("recorded.json")).expect("the record");
    let test = std::thread::current()
        .name()
        .expect("a test thread")
        .to_owned();
    all[&test].as_array().expect("a record").clone().into()
}

/// A digest that does not depend on the order of the keys.
fn digest(value: &Value) -> String {
    use std::fmt::Write as _;
    fn write(value: &Value, out: &mut String) {
        match value {
            Value::Array(values) => {
                out.push('[');
                for value in values {
                    write(value, out);
                }
                out.push(']');
            }
            Value::Object(entries) => {
                let mut keys: Vec<&String> = entries.keys().collect();
                keys.sort();
                out.push('{');
                for key in keys {
                    out.push_str(key);
                    write(&entries[key], out);
                }
                out.push('}');
            }
            other => {
                out.push_str(&other.to_string());
                out.push(',');
            }
        }
    }
    let mut text = String::new();
    write(value, &mut text);
    let mut hex = String::new();
    for byte in Sha256::digest(text.as_bytes()) {
        write!(hex, "{byte:02x}").expect("written to a String");
    }
    hex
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
    // Newer than the Node loop: the last answer keeps the tools.
    if body.contains("No quedan herramientas disponibles") {
        if let (Some(from), Some(to)) = (body.find(",\"tools\":["), body.find(",\"max_tokens\":")) {
            body.replace_range(from..to, "");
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
