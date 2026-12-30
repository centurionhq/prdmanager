//! Prototype of `deepseek-client.ts` (WO-1359). Not production code: it exists to show that each thing
//! the Node client does on the wire can be done in Rust, and to measure where it would differ.

use std::{collections::VecDeque, time::Duration};

use futures_util::StreamExt;
use reqwest::{header, Client, Response, StatusCode};
use serde_json::{json, Map, Value};
use tokio::sync::watch;

const FIXED_ERROR: &str =
    "El modelo de lenguaje no está disponible en este momento. Probá de nuevo en unos minutos.";
const NO_BALANCE: &str = "La cuenta del modelo no tiene saldo. Avisale a quien administra la plataforma para que la recargue.";
/// The opener of `DeepSeek`'s own tool syntax (U+FF5C, not ASCII pipes).
const SENTINEL: &str = "<\u{ff5c}\u{ff5c}";
const MAX_RETRIES: u32 = 1;

pub struct Config {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    /// What Node's fetch allows without headers, and between two pieces of the body: 300 s.
    pub idle_timeout: Duration,
}

/// The `AbortSignal` of a turn.
#[derive(Clone)]
pub struct Signal(watch::Receiver<bool>);

pub struct Abort(watch::Sender<bool>);

impl Abort {
    pub fn new() -> (Self, Signal) {
        let (sender, receiver) = watch::channel(false);
        (Self(sender), Signal(receiver))
    }

    pub fn abort(&self) {
        self.0.send_replace(true);
    }
}

impl Signal {
    pub fn aborted(&self) -> bool {
        *self.0.borrow()
    }

    async fn fired(&mut self) {
        // A dropped sender can no longer abort: wait for ever.
        if self.0.wait_for(|aborted| *aborted).await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

/// Why a call ends without finishing: both become one event, and neither carries the provider's words.
enum Stop {
    Aborted,
    Failed(Option<StatusCode>),
}

const FAILED: Stop = Stop::Failed(None);

/// One `LlmClient.streamChat`, with the events in the JSON shape of `LlmEvent`.
pub async fn stream_chat(
    config: &Config,
    input: &Value,
    signal: &Signal,
    emit: &mut (dyn FnMut(Value) + Send),
) {
    let mut signal = signal.clone();
    let result = async {
        let body = request_body(&config.model, input).to_string();
        let response = send(config, body, &mut signal).await?;
        consume(config, response, &mut signal, emit).await
    }
    .await;
    match result {
        Ok(finish) => emit(json!({"type": "done", "finishReason": finish})),
        Err(Stop::Aborted) => emit(json!({"type": "done", "finishReason": "aborted"})),
        Err(Stop::Failed(status)) => {
            let message = if status == Some(StatusCode::PAYMENT_REQUIRED) {
                NO_BALANCE
            } else {
                FIXED_ERROR
            };
            emit(json!({"type": "error", "code": "llm_error", "message": message}));
        }
    }
}

/// The same bytes `JSON.stringify` writes for the Node client's request (`preserve_order` keeps the keys).
pub fn request_body(model: &str, input: &Value) -> Value {
    let mut body = Map::new();
    body.insert("model".into(), json!(model));
    body.insert("stream".into(), json!(true));
    body.insert("stream_options".into(), json!({"include_usage": true}));
    let messages = list(&input["messages"]).iter().map(message).collect();
    body.insert("messages".into(), Value::Array(messages));
    let tools: Vec<Value> = list(&input["tools"])
        .iter()
        .map(|tool| {
            json!({"type": "function", "function": {
                "name": tool["name"], "description": tool["description"], "parameters": tool["parameters"],
            }})
        })
        .collect();
    if !tools.is_empty() {
        body.insert("tools".into(), Value::Array(tools));
    }
    body.insert("max_tokens".into(), input["maxTokens"].clone());
    if let Some(effort) = input.get("reasoningEffort") {
        body.insert("reasoning_effort".into(), effort.clone());
    }
    Value::Object(body)
}

pub fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn message(source: &Value) -> Value {
    let content = &source["content"];
    match text(&source["role"]) {
        "tool" => {
            json!({"role": "tool", "content": content, "tool_call_id": text(&source["toolCallId"])})
        }
        "assistant" => {
            let mut out = Map::new();
            out.insert("role".into(), json!("assistant"));
            out.insert("content".into(), content.clone());
            if !text(&source["reasoningContent"]).is_empty() {
                out.insert(
                    "reasoning_content".into(),
                    source["reasoningContent"].clone(),
                );
            }
            let calls: Vec<Value> = list(&source["toolCalls"])
                .iter()
                .map(|call| {
                    json!({"id": call["id"], "type": "function",
                           "function": {"name": call["name"], "arguments": call["argumentsJson"]}})
                })
                .collect();
            if !calls.is_empty() {
                out.insert("tool_calls".into(), Value::Array(calls));
            }
            Value::Object(out)
        }
        "user" if !list(&source["images"]).is_empty() => {
            let mut parts = vec![json!({"type": "text", "text": content})];
            parts.extend(list(&source["images"]).iter().map(|image| {
                let url = format!(
                    "data:{};base64,{}",
                    text(&image["mediaType"]),
                    text(&image["base64"])
                );
                json!({"type": "image_url", "image_url": {"url": url}})
            }));
            json!({"role": "user", "content": parts})
        }
        role => json!({"role": role, "content": content}),
    }
}

/// The request and the SDK's retry policy: once, and only while no response body has been read.
async fn send(config: &Config, body: String, signal: &mut Signal) -> Result<Response, Stop> {
    let client = Client::builder()
        .no_proxy()
        .read_timeout(config.idle_timeout)
        .build()
        .map_err(|_| FAILED)?;
    let url = format!("{}/chat/completions", config.base_url.trim_end_matches('/'));
    let mut attempt = 0;
    loop {
        if signal.aborted() {
            return Err(Stop::Aborted);
        }
        let request = client
            .post(&url)
            .bearer_auth(&config.api_key)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::ACCEPT, "application/json")
            .body(body.clone())
            .send();
        let outcome = tokio::select! {
            outcome = tokio::time::timeout(config.idle_timeout, request) => outcome,
            () = signal.fired() => return Err(Stop::Aborted),
        };
        let (status, wait) = match outcome {
            Ok(Ok(response)) if response.status().is_success() => return Ok(response),
            Ok(Ok(response)) => {
                let status = response.status();
                if !should_retry(&response) {
                    return Err(Stop::Failed(Some(status)));
                }
                (Some(status), retry_after(&response))
            }
            Ok(Err(_)) | Err(_) => (None, None),
        };
        if attempt == MAX_RETRIES {
            return Err(Stop::Failed(status));
        }
        let wait = wait.unwrap_or_else(|| backoff(attempt));
        tokio::select! {
            () = tokio::time::sleep(wait) => {}
            () = signal.fired() => return Err(Stop::Aborted),
        }
        attempt += 1;
    }
}

fn header_text<'a>(response: &'a Response, name: &str) -> Option<&'a str> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
}

fn should_retry(response: &Response) -> bool {
    match header_text(response, "x-should-retry") {
        Some("true") => true,
        Some("false") => false,
        _ => {
            let status = response.status().as_u16();
            matches!(status, 408 | 409 | 429) || status >= 500
        }
    }
}

/// `retry-after-ms`, or `retry-after` in seconds or as a date; only between zero and a minute.
fn retry_after(response: &Response) -> Option<Duration> {
    let number = |name| header_text(response, name).and_then(|v| v.trim().parse::<f64>().ok());
    let millis = number("retry-after-ms")
        .or_else(|| number("retry-after").map(|seconds| seconds * 1000.0))
        .or_else(|| {
            let date = header_text(response, "retry-after")?;
            let until = chrono::DateTime::parse_from_rfc2822(date).ok()?;
            let left = (until.to_utc() - chrono::Utc::now()).to_std().ok()?;
            Some(left.as_secs_f64() * 1000.0)
        })?;
    (0.0..=60_000.0)
        .contains(&millis)
        .then(|| Duration::from_secs_f64(millis / 1000.0))
}

/// Half a second doubled per attempt, eight at most, less up to a quarter at random.
fn backoff(attempt: u32) -> Duration {
    let mut byte = [0u8; 1];
    let _ = getrandom::fill(&mut byte);
    let jitter = 1.0 - f64::from(byte[0]) / 255.0 * 0.25;
    Duration::from_secs_f64((0.5 * 2f64.powf(f64::from(attempt))).min(8.0) * jitter)
}

/// The SSE decoding of the SDK: lines end in `\n`, `\r` or `\r\n`, and a blank one closes an event.
#[derive(Default)]
struct Sse {
    line: Vec<u8>,
    after_cr: bool,
    event: Option<String>,
    data: Vec<String>,
}

struct Event {
    name: Option<String>,
    data: String,
}

impl Sse {
    fn push(&mut self, bytes: &[u8], out: &mut VecDeque<Event>) {
        for &byte in bytes {
            if std::mem::take(&mut self.after_cr) && byte == b'\n' {
                continue;
            }
            if byte == b'\n' || byte == b'\r' {
                self.after_cr = byte == b'\r';
                out.extend(self.end_line());
            } else {
                self.line.push(byte);
            }
        }
    }

    fn end_line(&mut self) -> Option<Event> {
        let line = std::mem::take(&mut self.line);
        if line.is_empty() {
            if self.event.is_none() && self.data.is_empty() {
                return None;
            }
            return Some(Event {
                name: self.event.take(),
                data: std::mem::take(&mut self.data).join("\n"),
            });
        }
        let line = String::from_utf8_lossy(&line);
        let (field, value) = line.split_once(':').unwrap_or((&line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "data" => self.data.push(value.into()),
            "event" => self.event = Some(value.into()),
            // Comments (`: keep-alive`) have an empty field name.
            _ => {}
        }
        None
    }
}

/// What JavaScript takes for true.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

struct ToolCall {
    index: Option<i64>,
    id: String,
    name: String,
    arguments: String,
}

/// What `consumeStream` accumulates.
#[derive(Default)]
struct Turn {
    pending: String,
    suppressing: bool,
    calls: Vec<ToolCall>,
    finish: Option<&'static str>,
}

impl Turn {
    /// Content on its way out, holding back whatever could still become the sentinel.
    fn content(&mut self, delta: &str, emit: &mut (dyn FnMut(Value) + Send)) {
        if self.suppressing || delta.is_empty() {
            return;
        }
        self.pending.push_str(delta);
        let ready = if let Some(at) = self.pending.find(SENTINEL) {
            self.suppressing = true;
            let prose = self.pending[..at].to_owned();
            self.pending.clear();
            prose
        } else {
            let held = SENTINEL
                .char_indices()
                .skip(1)
                .map(|(end, _)| end)
                .filter(|&end| self.pending.ends_with(&SENTINEL[..end]))
                .max()
                .unwrap_or(0);
            let rest = self.pending.split_off(self.pending.len() - held);
            std::mem::replace(&mut self.pending, rest)
        };
        if !ready.is_empty() {
            emit(json!({"type": "token", "text": ready}));
        }
    }

    fn tool_call(&mut self, delta: &Value) {
        let index = delta["index"].as_i64();
        let arguments = text(&delta["function"]["arguments"]);
        if let Some(call) = self.calls.iter_mut().find(|call| call.index == index) {
            call.arguments.push_str(arguments);
        } else {
            self.calls.push(ToolCall {
                index,
                id: text(&delta["id"]).into(),
                name: text(&delta["function"]["name"]).into(),
                arguments: arguments.into(),
            });
        }
    }

    fn chunk(&mut self, chunk: &Value, emit: &mut (dyn FnMut(Value) + Send)) -> Result<(), Stop> {
        // `chunk.choices[0]` throws in Node when there is no `choices`.
        if chunk.get("choices").is_none_or(Value::is_null) {
            return Err(FAILED);
        }
        let choice = &chunk["choices"][0];
        let delta = &choice["delta"];
        let reasoning = text(&delta["reasoning_content"]);
        if !reasoning.is_empty() {
            // `.length` in JavaScript counts UTF-16 units, not bytes nor characters.
            let chars = reasoning.encode_utf16().count();
            emit(json!({"type": "reasoning", "chars": chars, "text": reasoning}));
        }
        self.content(text(&delta["content"]), emit);
        for call in list(&delta["tool_calls"]) {
            self.tool_call(call);
        }
        if truthy(&choice["finish_reason"]) {
            self.finish = Some(match text(&choice["finish_reason"]) {
                "tool_calls" => "tool_calls",
                "length" => "length",
                _ => "stop",
            });
        }
        if truthy(&chunk["usage"]) {
            emit(usage_event(&chunk["usage"]));
        }
        Ok(())
    }

    fn finish(self, emit: &mut (dyn FnMut(Value) + Send)) -> &'static str {
        if !self.suppressing && !self.pending.is_empty() {
            emit(json!({"type": "token", "text": self.pending}));
        }
        for call in self.calls {
            emit(json!({"type": "tool_call",
                        "toolCall": {"id": call.id, "name": call.name, "argumentsJson": call.arguments}}));
        }
        self.finish.unwrap_or("stop")
    }
}

fn usage_event(usage: &Value) -> Value {
    let mut out = Map::new();
    out.insert("type".into(), json!("usage"));
    let fields = [
        ("promptTokens", &usage["prompt_tokens"]),
        ("completionTokens", &usage["completion_tokens"]),
        ("totalTokens", &usage["total_tokens"]),
        ("cacheHitTokens", &usage["prompt_cache_hit_tokens"]),
        ("cacheMissTokens", &usage["prompt_cache_miss_tokens"]),
        (
            "reasoningTokens",
            &usage["completion_tokens_details"]["reasoning_tokens"],
        ),
    ];
    for (name, value) in fields {
        if !value.is_null() {
            out.insert(name.into(), value.clone());
        }
    }
    Value::Object(out)
}

async fn consume(
    config: &Config,
    response: Response,
    signal: &mut Signal,
    emit: &mut (dyn FnMut(Value) + Send),
) -> Result<&'static str, Stop> {
    let mut stream = response.bytes_stream();
    let mut sse = Sse::default();
    let mut events = VecDeque::new();
    let mut turn = Turn::default();
    loop {
        // Dropping the stream on the way out closes the connection, which is what stops the generation.
        let piece = tokio::select! {
            biased;
            () = signal.fired() => return Err(Stop::Aborted),
            piece = tokio::time::timeout(config.idle_timeout, stream.next()) => piece.map_err(|_| FAILED)?,
        };
        // An event only closes on a blank line: what is unterminated at the end is dropped, as in the SDK.
        let ended = piece.is_none();
        if let Some(bytes) = piece {
            sse.push(&bytes.map_err(|_| FAILED)?, &mut events);
        }
        while let Some(event) = events.pop_front() {
            if signal.aborted() {
                return Err(Stop::Aborted);
            }
            if event.data == "[DONE]" {
                return Ok(turn.finish(emit));
            }
            let data: Value = serde_json::from_str(&event.data).map_err(|_| FAILED)?;
            if event.name.as_deref() == Some("error") || truthy(&data["error"]) {
                return Err(FAILED);
            }
            turn.chunk(&data, emit)?;
        }
        if ended {
            return Ok(turn.finish(emit));
        }
    }
}
