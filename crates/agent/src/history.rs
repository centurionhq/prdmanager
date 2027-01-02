//! What of a long history is resent, and the protocol invariant it has to keep (`agent-loop.ts`,
//! `context-window.ts`, `written-content.ts`). What is persisted is never touched.

use std::collections::HashSet;

use serde_json::{json, Map, Value};

use crate::{
    fence::tool_result,
    message::{utf16_len, Message, Role, ToolCall},
    surrogates::parse_js,
};

pub const DEFAULT_MAX_HISTORY_MESSAGES: usize = 40;
pub const DEFAULT_MAX_HISTORY_TOKENS: i64 = 75_000;
/// Deliberately pessimistic: the window comes out smaller than the budget rather than larger.
pub(crate) const BYTES_PER_TOKEN: u64 = 3;
/// What a picture costs at most.
const MAX_IMAGE_TOKENS: u64 = 1_024;
/// Recent tool results are resent whole, and the boundary advances in steps of this size.
const KEPT_TOOL_RESULT_BYTES: usize = 36 * 1024;
const TOOL_RESULT_STEP_BYTES: usize = 36 * 1024;
const MIN_ELIDED_BYTES: usize = 1024;
/// Below this a note about written content saves next to nothing.
const MIN_SUMMARIZED_CHARS: u64 = 500;

/// How far the cut of the resend window moves at a time.
#[derive(Clone, Copy, Debug)]
pub struct ResendStep {
    pub tokens: u64,
    pub messages: usize,
}

#[must_use]
pub fn estimate_tokens(message: &Message) -> u64 {
    let calls: u64 = message
        .tool_calls
        .iter()
        .map(|call| utf16_len(&call.name) + utf16_len(&call.arguments_json))
        .sum();
    let reasoning = message.reasoning_content.as_deref().map_or(0, utf16_len);
    (utf16_len(&message.content) + reasoning + calls).div_ceil(BYTES_PER_TOKEN)
        + message.images.len() as u64 * MAX_IMAGE_TOKENS
}

fn signed_tokens(message: &Message) -> i64 {
    i64::try_from(estimate_tokens(message)).unwrap_or(i64::MAX)
}

fn first_units(text: &str, limit: usize) -> &str {
    let mut units = 0;
    let end = text.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > limit
    });
    end.map_or(text, |(at, _)| &text[..at])
}

/// One message standing for everything that fell outside the window.
#[must_use]
pub fn compacted_summary(dropped: &[Message]) -> Option<Message> {
    if dropped.is_empty() {
        return None;
    }
    let asked: Vec<String> = dropped
        .iter()
        .filter(|m| m.role == Role::User)
        .map(|m| m.content.trim())
        .filter(|c| !c.is_empty())
        .map(|c| format!("\"{}\"", first_units(c, 200)))
        .collect();
    let mut tools: Vec<&str> = vec![];
    for message in dropped.iter().filter(|m| m.role == Role::Tool) {
        let name = message.name.as_deref().unwrap_or("herramienta");
        if !tools.contains(&name) {
            tools.push(name);
        }
    }
    let mut lines = vec![format!(
        "[Resumen de {} mensajes anteriores de esta conversación, recortados por tamaño. La conversación completa sigue visible para el usuario.]",
        dropped.len()
    )];
    if !asked.is_empty() {
        lines.push(format!("Lo que se pidió antes: {}", asked.join(" | ")));
    }
    if !tools.is_empty() {
        lines.push(format!(
            "Herramientas ya usadas: {}. No hace falta repetirlas salvo que necesites datos nuevos.",
            tools.join(", ")
        ));
    }
    Some(Message::user(lines.join("\n")))
}

/// A `tool` answers a specific call: the cut moves back to the first message that stands on its own.
fn aligned_start(messages: &[Message], start: usize) -> usize {
    let mut index = start;
    while index > 0 && messages.get(index).is_some_and(|m| m.role == Role::Tool) {
        index -= 1;
    }
    index
}

/// The system message plus the most recent ones, bounded by count and by estimated tokens.
#[must_use]
pub fn bound_messages_for_resend(
    messages: &[Message],
    max_messages: usize,
    max_tokens: i64,
    step: Option<ResendStep>,
) -> Vec<Message> {
    let system = messages.first().filter(|m| m.role == Role::System);
    let rest = &messages[usize::from(system.is_some())..];
    let tail = max_messages.saturating_sub(usize::from(system.is_some()));
    let mut start = if rest.len() > tail {
        aligned_start(rest, rest.len() - tail)
    } else {
        0
    };
    let budget = max_tokens - system.map_or(0, signed_tokens);
    let mut from_start: i64 = rest[start..].iter().map(signed_tokens).sum();
    while start < rest.len() && from_start > budget {
        from_start -= signed_tokens(&rest[start]);
        start += 1;
    }
    // The size cut can land mid-turn just as the count cut can.
    if let Some(step) = step.filter(|_| start > 0) {
        start = stepped_start(rest, start, budget, tail, step);
    }
    start = aligned_start(rest, start);

    let summary = compacted_summary(&rest[..start]);
    system
        .cloned()
        .into_iter()
        .chain(summary)
        .chain(rest[start..].iter().cloned())
        .collect()
}

/// A cut that moves with every call changes what follows the pinned messages, and all of it is paid for
/// again: moved in steps it stays put. Never past the last turn that asked for tools.
fn stepped_start(
    rest: &[Message],
    start: usize,
    budget: i64,
    tail: usize,
    step: ResendStep,
) -> usize {
    let sizes: Vec<i64> = rest.iter().map(signed_tokens).collect();
    let size = i64::try_from(step.tokens).unwrap_or(i64::MAX).max(1);
    let over = (sizes.iter().sum::<i64>() - budget).max(0);
    let dropped = (over + size - 1) / size * size;
    let (mut by_tokens, mut gone) = (0, 0);
    while by_tokens < rest.len() && gone < dropped {
        gone += sizes[by_tokens];
        by_tokens += 1;
    }
    let by_messages = rest
        .len()
        .saturating_sub(tail)
        .div_ceil(step.messages.max(1))
        * step.messages;
    let last = rest
        .iter()
        .rposition(|m| m.role == Role::Assistant)
        .unwrap_or(rest.len().saturating_sub(1));
    start.max(start.max(by_tokens).max(by_messages).min(last))
}

/// Old tool results become a short reference; the message stays, so a call never loses its result.
#[must_use]
pub fn elide_old_tool_results(messages: &[Message]) -> Vec<Message> {
    let size = |m: &Message| {
        if m.role == Role::Tool {
            m.content.len()
        } else {
            0
        }
    };
    let total: usize = messages.iter().map(size).sum();
    let boundary = total.saturating_sub(KEPT_TOOL_RESULT_BYTES) / TOOL_RESULT_STEP_BYTES
        * TOOL_RESULT_STEP_BYTES;
    // The results after the last assistant message are the ones it has not read yet.
    let unread = messages.iter().rposition(|m| m.role == Role::Assistant);
    let mut seen = 0;
    messages
        .iter()
        .enumerate()
        .map(|(index, message)| {
            let bytes = size(message);
            seen += bytes;
            let mut out = message.clone();
            if unread.is_some_and(|unread| index <= unread) && seen <= boundary && bytes >= MIN_ELIDED_BYTES {
                let name = message.name.as_deref().unwrap_or("una herramienta");
                out.content = format!("[Resultado anterior de {name} omitido para ahorrar contexto ({bytes} bytes). Si todavía lo necesitás, volvé a llamar la herramienta.]");
            }
            out
        })
        .collect()
}

/// Takes out, at any depth, the texts of an edit that was applied, and says how long each was.
fn omit_long_texts(value: &mut Value) -> bool {
    let mut any = false;
    match value {
        Value::Object(object) => {
            let mut omitted = Map::new();
            object.retain(|name, held| {
                let length = held.as_str().map(utf16_len);
                let long = length.filter(|&l| l >= MIN_SUMMARIZED_CHARS);
                if let Some(length) = long {
                    omitted.insert(name.clone(), json!(length));
                }
                long.is_none()
            });
            for held in object.values_mut() {
                any |= omit_long_texts(held);
            }
            if !omitted.is_empty() {
                object.insert("omittedFromHistory".into(), Value::Object(omitted));
                any = true;
            }
        }
        Value::Array(items) => {
            for item in items {
                any |= omit_long_texts(item);
            }
        }
        _ => {}
    }
    any
}

fn summarize_edit(call: &ToolCall) -> ToolCall {
    let Some(mut arguments) = parse_js(&call.arguments_json) else {
        return call.clone();
    };
    if !omit_long_texts(&mut arguments) {
        return call.clone();
    }
    ToolCall {
        arguments_json: arguments.to_string(),
        ..call.clone()
    }
}

fn summarize_call(call: &ToolCall) -> ToolCall {
    let names: &[&str] = match call.name.as_str() {
        "create_design_file" | "append_design_file" => &["content"],
        "patch_design_file" => &["expectedText", "replacement"],
        "edit_draft" | "edit_design_element" | "edit_design_source" | "edit_design_system" => {
            return summarize_edit(call)
        }
        _ => return call.clone(),
    };
    let Some(Value::Object(mut arguments)) = parse_js(&call.arguments_json) else {
        return call.clone();
    };
    let mut omitted = Map::new();
    for &name in names {
        let length = arguments.get(name).and_then(Value::as_str).map(utf16_len);
        if let Some(length) = length.filter(|&l| l >= MIN_SUMMARIZED_CHARS) {
            arguments.shift_remove(name);
            omitted.insert(name.into(), json!(length));
        }
    }
    if omitted.is_empty() {
        return call.clone();
    }
    arguments.insert("omittedFromHistory".into(), Value::Object(omitted));
    ToolCall {
        arguments_json: Value::Object(arguments).to_string(),
        ..call.clone()
    }
}

/// What the agent already wrote is in the document or the design's files: the argument is taken out and its size said. A
/// call that failed keeps its content, since nothing else holds it.
#[must_use]
pub fn summarize_written_content(messages: &[Message]) -> Vec<Message> {
    let written: HashSet<&str> = messages
        .iter()
        .filter(|m| m.role == Role::Tool && m.tool_ok != Some(false))
        .filter_map(|m| m.tool_call_id.as_deref())
        .collect();
    messages
        .iter()
        .map(|message| {
            let mut out = message.clone();
            if message.role == Role::Assistant {
                for call in &mut out.tool_calls {
                    if written.contains(call.id.as_str()) {
                        *call = summarize_call(call);
                    }
                }
            }
            out
        })
        .collect()
}

/// The resend window after elision, with the first `pinned` messages kept out of the cut.
pub(crate) fn resend_window(
    history: &[Message],
    max_messages: usize,
    pinned: usize,
    step: Option<ResendStep>,
) -> Vec<Message> {
    let mut elided = elide_old_tool_results(&summarize_written_content(history));
    let tail = elided.split_off(pinned.min(elided.len()));
    let head_tokens: i64 = elided.iter().map(signed_tokens).sum();
    let bounded = bound_messages_for_resend(
        &tail,
        max_messages.saturating_sub(elided.len()),
        DEFAULT_MAX_HISTORY_TOKENS - head_tokens,
        step,
    );
    elided.extend(bounded);
    elided
}

/// A result for every call this turn asked for and never answered, so what is persisted is always valid.
#[must_use]
pub fn seal_unanswered_tool_calls(mut messages: Vec<Message>) -> Vec<Message> {
    let answered: HashSet<String> = messages
        .iter()
        .filter(|m| m.role == Role::Tool)
        .filter_map(|m| m.tool_call_id.clone())
        .collect();
    let result =
        json!({"error": "interrupted", "message": "the turn ended before this tool call ran"})
            .to_string();
    let sealed: Vec<Message> = messages
        .iter()
        .filter(|m| m.role == Role::Assistant)
        .flat_map(|m| &m.tool_calls)
        .filter(|call| !answered.contains(&call.id))
        .map(|call| Message {
            tool_ok: Some(false),
            ..tool_result(call, &result)
        })
        .collect();
    messages.extend(sealed);
    messages
}

/// A saved history where a kill left calls with no result: each gets one saying it is unknown whether it
/// ran, so the provider accepts the history and the model checks before writing again.
#[must_use]
pub fn seal_replayed_history(messages: Vec<Message>) -> Vec<Message> {
    let unknown = json!({"error": "interrupted", "message": "the server stopped before the result of this call was saved: it may or may not have been applied. Read the current state before repeating it"}).to_string();
    let mut sealed = vec![];
    let mut unanswered: Vec<ToolCall> = vec![];
    for message in messages {
        if message.role == Role::Tool {
            unanswered.retain(|call| Some(call.id.as_str()) != message.tool_call_id.as_deref());
        } else {
            sealed.extend(
                unanswered
                    .drain(..)
                    .map(|call| tool_result(&call, &unknown)),
            );
        }
        if message.role == Role::Assistant {
            unanswered.clone_from(&message.tool_calls);
        }
        sealed.push(message);
    }
    sealed.extend(unanswered.iter().map(|call| tool_result(call, &unknown)));
    sealed
}

/// What the provider would refuse in this list; empty when it is valid.
#[must_use]
pub fn tool_call_sequence_issues(messages: &[Message]) -> Vec<String> {
    let mut issues = vec![];
    let mut emitted: Vec<&str> = vec![];
    let mut answered = HashSet::new();
    for message in messages {
        match (message.role, message.tool_call_id.as_deref()) {
            (Role::Assistant, _) => {
                emitted.extend(message.tool_calls.iter().map(|c| c.id.as_str()));
            }
            (Role::Tool, None) => issues.push("a tool message carries no toolCallId".to_owned()),
            (Role::Tool, Some(id)) if !emitted.contains(&id) => issues.push(format!(
                "tool result {id} appears before the assistant message that requested it"
            )),
            (Role::Tool, Some(id)) => {
                if !answered.insert(id) {
                    issues.push(format!("tool call {id} has more than one result"));
                }
            }
            _ => {}
        }
    }
    let mut seen = HashSet::new();
    for id in emitted {
        if seen.insert(id) && !answered.contains(id) {
            issues.push(format!("tool call {id} was requested but never answered"));
        }
    }
    issues
}

/// A cut argument is not JSON, and the provider refuses to be sent it back.
#[must_use]
pub fn with_valid_arguments(mut call: ToolCall) -> ToolCall {
    if parse_js(&call.arguments_json).is_none() {
        call.arguments_json = "{}".into();
    }
    call
}
