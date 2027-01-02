//! `deepseek-client.ts`: one streaming call to the chat completions of `DeepSeek`, with the retry policy of
//! the `openai` SDK. Unlike Node, a call aborted half way says `aborted` and hands on no cut tool call.

use std::{collections::VecDeque, fmt, time::Duration};

use futures_util::StreamExt;
use reqwest::{header, Client, Response, StatusCode};
use serde_json::{json, Map, Value};

use crate::{
    llm::{ChatRequest, Llm, LlmEvent, LlmFinish},
    message::{Message, Role, ToolCall, Usage},
    signal::Signal,
    sse::{Decoder, Frame},
    surrogates::{mark, Joiner},
};

pub const DEFAULT_BASE_URL: &str = "https://api.deepseek.com";
pub const DEFAULT_MODEL: &str = "deepseek-flash";
/// The most `max_tokens` takes, reasoning included.
pub const MAX_OUTPUT_TOKENS: u64 = 393_216;
const VISION_MODELS: [&str; 3] = [
    DEFAULT_MODEL,
    "deepseek-v4-flash",
    "deepseek-v4-flash-vision-exp",
];

const FIXED_ERROR: &str =
    "El modelo de lenguaje no está disponible en este momento. Probá de nuevo en unos minutos.";
const NO_BALANCE: &str = "La cuenta del modelo no tiene saldo. Avisale a quien administra la plataforma para que la recargue.";
/// The opener of `DeepSeek`'s own tool syntax (U+FF5C, not ASCII pipes): a model that writes it as text is
/// calling a tool it cannot reach, and nothing from it on is an answer.
const SENTINEL: &str = "<\u{ff5c}\u{ff5c}";
const MAX_RETRIES: u32 = 1;

pub struct Config {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    /// What Node's fetch allows without headers, and between two pieces of the body.
    pub idle_timeout: Duration,
}

impl Config {
    #[must_use]
    pub fn new(api_key: impl Into<String>) -> Self {
        Self {
            base_url: DEFAULT_BASE_URL.into(),
            api_key: api_key.into(),
            model: DEFAULT_MODEL.into(),
            idle_timeout: Duration::from_secs(300),
        }
    }
}

impl fmt::Debug for Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Config")
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .finish_non_exhaustive()
    }
}

#[derive(Debug)]
pub struct DeepSeek {
    config: Config,
    client: Client,
}

/// Why a call ends without finishing. Neither carries the provider's words.
enum Stop {
    Aborted,
    Failed {
        status: Option<StatusCode>,
        cause: &'static str,
        /// The provider's code and message, fit for the log.
        reason: Option<String>,
    },
}

const fn failed(cause: &'static str) -> Stop {
    Stop::Failed {
        status: None,
        cause,
        reason: None,
    }
}

const MAX_REASON_CHARS: usize = 200;
/// A run this long that is also in the request is taken for the provider quoting it.
const ECHO_CHARS: usize = 24;

/// `error.code` and `error.message` of what the provider answered, without what could be the request's or
/// the key's: quoted text, masked or whole keys, and a message that repeats the request.
fn provider_reason(answer: &Value, api_key: &str, request: &str) -> Option<String> {
    let error = &answer["error"];
    let code = [&error["code"], &error["type"]]
        .into_iter()
        .find_map(Value::as_str)
        .unwrap_or_default();
    let message = text(&error["message"]);
    let chars: Vec<char> = message.chars().take(MAX_REASON_CHARS).collect();
    let echoes = chars
        .windows(ECHO_CHARS)
        .any(|run| request.contains(&run.iter().collect::<String>()));
    let mut quoted = false;
    let unquoted: String = chars
        .into_iter()
        .filter(|&c| {
            let mark = matches!(c, '"' | '`' | '\'');
            quoted ^= mark;
            !mark && !quoted
        })
        .collect();
    let words: Vec<&str> = unquoted
        .split_whitespace()
        .map(|word| {
            let secret = word.contains("sk-")
                || word.contains("**")
                || (!api_key.is_empty() && word.contains(api_key));
            if secret {
                "[redacted]"
            } else {
                word
            }
        })
        .collect();
    let message = if echoes {
        "[omitted: quotes the request]".to_owned()
    } else {
        words.join(" ")
    };
    let reason = format!("{code} {message}").trim().to_owned();
    (!reason.is_empty()).then_some(reason)
}

impl DeepSeek {
    /// # Errors
    /// If the TLS backend cannot start.
    pub fn new(config: Config) -> Result<Self, reqwest::Error> {
        let client = Client::builder()
            .no_proxy()
            .read_timeout(config.idle_timeout)
            .build()?;
        Ok(Self { config, client })
    }

    #[must_use]
    pub fn model(&self) -> &str {
        &self.config.model
    }

    #[must_use]
    pub fn takes_images(&self) -> bool {
        VISION_MODELS.contains(&self.config.model.as_str())
    }

    async fn reason_of(&self, response: Response, request: &str) -> Option<String> {
        let answer = tokio::time::timeout(self.config.idle_timeout, response.bytes())
            .await
            .ok()?
            .ok()?;
        let answer = serde_json::from_slice(&answer).ok()?;
        provider_reason(&answer, &self.config.api_key, request)
    }

    /// The request and the SDK's retry policy: once, and only while no response body has been read.
    async fn send(&self, body: String, signal: &Signal) -> Result<Response, Stop> {
        let url = format!(
            "{}/chat/completions",
            self.config.base_url.trim_end_matches('/')
        );
        let mut attempt = 0;
        loop {
            if signal.aborted() {
                return Err(Stop::Aborted);
            }
            let request = self
                .client
                .post(&url)
                .bearer_auth(&self.config.api_key)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::ACCEPT, "application/json")
                .body(body.clone())
                .send();
            let outcome = tokio::select! {
                outcome = tokio::time::timeout(self.config.idle_timeout, request) => outcome,
                () = signal.fired() => return Err(Stop::Aborted),
            };
            let (stop, wait) = match outcome {
                Ok(Ok(response)) if response.status().is_success() => return Ok(response),
                Ok(Ok(response)) => {
                    let status = Some(response.status());
                    let (retry, wait) = (should_retry(&response), retry_after(&response));
                    let reason = if retry && attempt < MAX_RETRIES {
                        None
                    } else {
                        tokio::select! {
                            reason = self.reason_of(response, &body) => reason,
                            () = signal.fired() => return Err(Stop::Aborted),
                        }
                    };
                    let stop = Stop::Failed {
                        status,
                        cause: "status",
                        reason,
                    };
                    if !retry {
                        return Err(stop);
                    }
                    (stop, wait)
                }
                Ok(Err(_)) => (failed("connection"), None),
                Err(_) => (failed("timeout"), None),
            };
            if attempt == MAX_RETRIES {
                return Err(stop);
            }
            let wait = wait.unwrap_or_else(|| backoff(attempt));
            tokio::select! {
                () = tokio::time::sleep(wait) => {}
                () = signal.fired() => return Err(Stop::Aborted),
            }
            attempt += 1;
        }
    }

    async fn consume(
        &self,
        response: Response,
        signal: &Signal,
        turn: &mut Turn,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) -> Result<(), Stop> {
        let mut stream = response.bytes_stream();
        let mut decoder = Decoder::default();
        let mut frames = VecDeque::new();
        loop {
            // Dropping the stream on the way out closes the connection, which is what stops the generation.
            let piece = tokio::select! {
                biased;
                () = signal.fired() => return Err(Stop::Aborted),
                piece = tokio::time::timeout(self.config.idle_timeout, stream.next()) =>
                    piece.map_err(|_| failed("timeout"))?,
            };
            // An event only closes on a blank line: what is unterminated at the end is dropped.
            let ended = piece.is_none();
            if let Some(bytes) = piece {
                decoder.push(&bytes.map_err(|_| failed("connection"))?, &mut frames);
            }
            while let Some(frame) = frames.pop_front() {
                if signal.aborted() {
                    return Err(Stop::Aborted);
                }
                if frame.data == "[DONE]" {
                    return Ok(());
                }
                turn.frame(&frame, emit)?;
            }
            if ended {
                return Ok(());
            }
        }
    }
}

impl Llm for DeepSeek {
    fn model(&self) -> &str {
        &self.config.model
    }

    async fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        signal: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        let mut turn = Turn::default();
        let result = async {
            let body = request_body(&self.config.model, &request).to_string();
            let response = self.send(body.clone(), signal).await?;
            let read = self.consume(response, signal, &mut turn, emit).await;
            // An error sent inside the stream is explained the same way.
            read.map_err(|stop| match (stop, turn.error.take()) {
                (Stop::Failed { status, cause, .. }, Some(error)) => Stop::Failed {
                    status,
                    cause,
                    reason: provider_reason(&error, &self.config.api_key, &body),
                },
                (stop, _) => stop,
            })
        }
        .await;
        match result {
            Ok(()) => turn.finish(emit),
            Err(Stop::Aborted) => {
                // The prose already received is the person's; a half-made call is not.
                turn.flush(emit);
                emit(LlmEvent::Done {
                    finish_reason: LlmFinish::Aborted,
                });
            }
            Err(Stop::Failed {
                status,
                cause,
                reason,
            }) => {
                tracing::error!(
                    status = status.map(|s| s.as_u16()),
                    cause,
                    reason,
                    "deepseek call failed"
                );
                let message = if status == Some(StatusCode::PAYMENT_REQUIRED) {
                    NO_BALANCE
                } else {
                    FIXED_ERROR
                };
                emit(LlmEvent::Error {
                    code: "llm_error",
                    message,
                });
            }
        }
    }
}

/// The same bytes `JSON.stringify` writes for the Node client's request.
fn request_body(model: &str, request: &ChatRequest<'_>) -> Value {
    let mut body = Map::new();
    body.insert("model".into(), json!(model));
    body.insert("stream".into(), json!(true));
    body.insert("stream_options".into(), json!({"include_usage": true}));
    let messages = request.messages.iter().map(wire_message).collect();
    body.insert("messages".into(), Value::Array(messages));
    if !request.tools.is_empty() {
        let tools = request
            .tools
            .iter()
            .map(|tool| json!({"type": "function", "function": tool}))
            .collect();
        body.insert("tools".into(), Value::Array(tools));
    }
    body.insert("max_tokens".into(), json!(request.max_tokens));
    if let Some(effort) = request.reasoning_effort {
        body.insert("reasoning_effort".into(), json!(effort));
    }
    Value::Object(body)
}

fn wire_message(message: &Message) -> Value {
    let content = &message.content;
    match message.role {
        Role::Tool => json!({"role": "tool", "content": content,
                             "tool_call_id": message.tool_call_id.as_deref().unwrap_or_default()}),
        Role::Assistant => {
            let mut out = Map::new();
            out.insert("role".into(), json!("assistant"));
            out.insert("content".into(), json!(content));
            if let Some(reasoning) = message
                .reasoning_content
                .as_deref()
                .filter(|r| !r.is_empty())
            {
                out.insert("reasoning_content".into(), json!(reasoning));
            }
            if !message.tool_calls.is_empty() {
                let calls = message
                    .tool_calls
                    .iter()
                    .map(|call| {
                        json!({"id": call.id, "type": "function",
                               "function": {"name": call.name, "arguments": call.arguments_json}})
                    })
                    .collect();
                out.insert("tool_calls".into(), Value::Array(calls));
            }
            Value::Object(out)
        }
        Role::User if !message.images.is_empty() => {
            let mut parts = vec![json!({"type": "text", "text": content})];
            parts.extend(message.images.iter().map(|image| {
                let url = format!("data:{};base64,{}", image.media_type, image.base64);
                json!({"type": "image_url", "image_url": {"url": url}})
            }));
            json!({"role": "user", "content": parts})
        }
        role => json!({"role": role, "content": content}),
    }
}

fn header_text<'a>(response: &'a Response, name: &str) -> Option<&'a str> {
    response.headers().get(name)?.to_str().ok()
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
    let number = |name| header_text(response, name)?.trim().parse::<f64>().ok();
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

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

struct Accumulated {
    index: Option<i64>,
    call: ToolCall,
    arguments: Joiner,
}

/// What `consumeStream` accumulates.
#[derive(Default)]
struct Turn {
    content: Joiner,
    reasoning: Joiner,
    pending: String,
    suppressing: bool,
    calls: Vec<Accumulated>,
    finish: Option<LlmFinish>,
    /// The chunk that reported an error.
    error: Option<Value>,
}

impl Turn {
    /// Content on its way out, holding back whatever could still become the sentinel.
    fn token(&mut self, delta: &str, emit: &mut (dyn FnMut(LlmEvent) + Send)) {
        if self.suppressing || delta.is_empty() {
            return;
        }
        self.pending.push_str(delta);
        let ready = if let Some(at) = self.pending.find(SENTINEL) {
            self.suppressing = true;
            tracing::warn!("deepseek emitted tool-invocation markup as content; suppressed");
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
            emit(LlmEvent::Token { text: ready });
        }
    }

    fn tool_call(&mut self, delta: &Value, emit: &mut (dyn FnMut(LlmEvent) + Send)) {
        let index = delta["index"].as_i64();
        let at = self
            .calls
            .iter()
            .position(|c| c.index == index)
            .unwrap_or_else(|| {
                let (id, name) = (text(&delta["id"]), text(&delta["function"]["name"]));
                if !name.is_empty() {
                    emit(LlmEvent::ToolCallStart {
                        id: id.into(),
                        name: name.into(),
                    });
                }
                self.calls.push(Accumulated {
                    index,
                    call: ToolCall {
                        id: id.into(),
                        name: name.into(),
                        arguments_json: String::new(),
                    },
                    arguments: Joiner::default(),
                });
                self.calls.len() - 1
            });
        let entry = &mut self.calls[at];
        let (joined, _) = entry.arguments.push(text(&delta["function"]["arguments"]));
        entry.call.arguments_json.push_str(&joined);
    }

    fn frame(
        &mut self,
        frame: &Frame,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) -> Result<(), Stop> {
        let chunk: Value =
            serde_json::from_str(&mark(&frame.data)).map_err(|_| failed("malformed chunk"))?;
        if frame.name.as_deref() == Some("error") || truthy(&chunk["error"]) {
            self.error = Some(chunk);
            return Err(failed("error in the stream"));
        }
        // `chunk.choices[0]` throws in Node when there is no `choices`.
        if chunk.get("choices").is_none_or(Value::is_null) {
            return Err(failed("chunk without choices"));
        }
        let choice = &chunk["choices"][0];
        let delta = &choice["delta"];
        let (reasoning, chars) = self.reasoning.push(text(&delta["reasoning_content"]));
        if chars > 0 {
            emit(LlmEvent::Reasoning {
                chars,
                text: reasoning,
            });
        }
        let (content, _) = self.content.push(text(&delta["content"]));
        self.token(&content, emit);
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            self.tool_call(call, emit);
        }
        if truthy(&choice["finish_reason"]) {
            self.finish = Some(match text(&choice["finish_reason"]) {
                "tool_calls" => LlmFinish::ToolCalls,
                "length" => LlmFinish::Length,
                _ => LlmFinish::Stop,
            });
        }
        if truthy(&chunk["usage"]) {
            emit(LlmEvent::Usage(usage(&chunk["usage"])));
        }
        Ok(())
    }

    /// Releases what was held back.
    fn flush(&mut self, emit: &mut (dyn FnMut(LlmEvent) + Send)) {
        let half = self.content.flush();
        self.token(half, emit);
        if !self.suppressing && !self.pending.is_empty() {
            emit(LlmEvent::Token {
                text: std::mem::take(&mut self.pending),
            });
        }
    }

    fn finish(mut self, emit: &mut (dyn FnMut(LlmEvent) + Send)) {
        self.flush(emit);
        for mut entry in self.calls {
            entry.call.arguments_json.push_str(entry.arguments.flush());
            emit(LlmEvent::ToolCall {
                tool_call: entry.call,
            });
        }
        emit(LlmEvent::Done {
            finish_reason: self.finish.unwrap_or(LlmFinish::Stop),
        });
    }
}

/// `prompt_cache_*` are `DeepSeek`'s own fields.
fn usage(usage: &Value) -> Usage {
    let count = |name: &str| usage[name].as_u64();
    Usage {
        prompt_tokens: count("prompt_tokens").unwrap_or_default(),
        completion_tokens: count("completion_tokens").unwrap_or_default(),
        total_tokens: count("total_tokens").unwrap_or_default(),
        cache_hit_tokens: count("prompt_cache_hit_tokens"),
        cache_miss_tokens: count("prompt_cache_miss_tokens"),
        reasoning_tokens: usage["completion_tokens_details"]["reasoning_tokens"].as_u64(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_logged_reason_carries_no_key_and_nothing_of_the_request() {
        let reason = |message: &str| {
            let answer = json!({"error": {"code": "invalid_request_error", "message": message}});
            let request = r#"{"messages":[{"content":"the secret plan for the next quarter"}]}"#;
            provider_reason(&answer, "sk-abc", request).unwrap()
        };

        assert_eq!(
            reason("Your api key: ****abcd is invalid, not 'hola'"),
            "invalid_request_error Your api key: [redacted] is invalid, not"
        );
        assert_eq!(
            reason("Bad content: the secret plan for the next quarter"),
            "invalid_request_error [omitted: quotes the request]"
        );
    }

    #[test]
    fn a_tool_call_is_announced_once_as_soon_as_it_is_named() {
        let mut turn = Turn::default();
        let mut events = vec![];
        let mut emit = |event| events.push(event);
        let first = json!({"index": 0, "id": "c1", "function": {"name": "echo", "arguments": "{"}});
        turn.tool_call(&first, &mut emit);
        turn.tool_call(
            &json!({"index": 0, "function": {"arguments": "}"}}),
            &mut emit,
        );

        assert_eq!(
            events,
            [LlmEvent::ToolCallStart {
                id: "c1".into(),
                name: "echo".into(),
            }]
        );
    }
}
