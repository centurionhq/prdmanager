//! The model of a job, and what the job records as events while it runs.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex, PoisonError,
    },
    time::Instant,
};

use prdm_agent::{
    history::with_valid_arguments, ChatRequest, Checkpoint, Llm, LlmEvent, Message, Signal,
    ToolSpec, Tools, Usage,
};
use serde_json::{json, Value};
use uuid::Uuid;

use super::budget::BUDGET_EVENT;
use super::job::{may_design, Shared, CHECKPOINT, STEPS};
use crate::jobs::Queue;

/// The model of one job: the permission is asked again before every call, and each call is recorded as
/// an event with what it cost, never its content.
pub(super) struct Recorded<L> {
    pub(super) shared: Arc<Shared<L>>,
    pub(super) queue: Queue,
    pub(super) job: Uuid,
    pub(super) org: String,
    pub(super) project: Uuid,
    pub(super) user: String,
    pub(super) calls: AtomicUsize,
    pub(super) refused: AtomicBool,
    /// What earlier attempts of the job spent.
    pub(super) prior: u64,
    /// The budget of the job over all its attempts.
    pub(super) total: AtomicU64,
    /// Whether the person was told that the budget is running out.
    pub(super) warned: AtomicBool,
    pub(super) usages: Mutex<Vec<Usage>>,
}

impl<L> Recorded<L> {
    pub(super) fn usages(&self) -> Vec<Usage> {
        self.usages
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// What the provider reported of this attempt.
    pub(super) fn spent(&self) -> u64 {
        self.usages().iter().map(|usage| usage.total_tokens).sum()
    }

    /// Says once, at 80 % of the budget, that it is running out.
    async fn warn_budget(&self) {
        let (used, budget) = (
            self.prior + self.spent(),
            self.total.load(Ordering::Relaxed),
        );
        if budget == 0
            || used.saturating_mul(5) < budget.saturating_mul(4)
            || self.warned.swap(true, Ordering::Relaxed)
        {
            return;
        }
        let data = json!({ "type": BUDGET_EVENT, "used": used, "budget": budget });
        if self.queue.append_event(self.job, &data).await.is_err() {
            tracing::error!("a design job could not say its budget is running out");
        }
    }
}

impl<L: Llm> Llm for Recorded<L> {
    fn model(&self) -> &str {
        self.shared.llm.model()
    }

    async fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        signal: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        let call = self.calls.fetch_add(1, Ordering::Relaxed) + 1;
        let started = Instant::now();
        let mut tools = Vec::new();
        let mut spent = None;
        let mut finish = json!("interrupted");
        let allowed = may_design(&self.shared.pool, &self.org, self.project, &self.user).await;
        if matches!(allowed, Ok(true)) {
            self.shared
                .llm
                .stream_chat(request, signal, &mut |event| {
                    match &event {
                        LlmEvent::Usage(usage) => spent = Some(*usage),
                        LlmEvent::ToolCall { tool_call } => tools.push(tool_call.name.clone()),
                        LlmEvent::Done { finish_reason } => finish = json!(finish_reason),
                        LlmEvent::Error { .. } => finish = json!("error"),
                        _ => {}
                    }
                    emit(event);
                })
                .await;
        } else {
            self.refused.store(true, Ordering::Relaxed);
            emit(LlmEvent::Error {
                code: "forbidden",
                message: "forbidden",
            });
        }
        let mut data = json!({
            "type": "usage",
            "call": call,
            "agent": "designer",
            "job": self.job,
            "phase": request.phase,
            "attempt": request.attempt,
            "model": self.model(),
            "effort": request.reasoning_effort,
            "maxTokens": request.max_tokens,
        });
        if let Some(usage) = spent {
            self.usages
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(usage);
            if let (Some(data), Ok(Value::Object(usage))) =
                (data.as_object_mut(), serde_json::to_value(usage))
            {
                data.extend(usage);
            }
        }
        data["finishReason"] = finish;
        data["tools"] = tools.into();
        data["ms"] = u64::try_from(started.elapsed().as_millis())
            .unwrap_or(u64::MAX)
            .into();
        if self.queue.append_event(self.job, &data).await.is_err() {
            tracing::error!("a design job could not record a call");
        }
        self.warn_budget().await;
    }
}

/// The conversation stored as job events, never streamed out.
pub(super) struct Store<'a> {
    pub(super) queue: &'a Queue,
    pub(super) job: Uuid,
    pub(super) saved: &'a AtomicUsize,
    /// The part of the job the messages are of, so only its own are restored.
    pub(super) segment: Option<usize>,
    /// What the run already holds after the pinned messages.
    pub(super) base: &'a [Message],
}

pub(super) fn resendable(messages: &[Message]) -> impl Iterator<Item = Message> + '_ {
    messages.iter().cloned().map(|mut message| {
        message.tool_calls = message
            .tool_calls
            .into_iter()
            .map(with_valid_arguments)
            .collect();
        message
    })
}

impl Checkpoint for Store<'_> {
    async fn save(&self, new_messages: &[Message]) {
        let transcript: Vec<Message> = self
            .base
            .iter()
            .cloned()
            .chain(resendable(new_messages))
            .collect();
        let saved = self.saved.load(Ordering::Relaxed);
        if transcript.len() <= saved {
            return;
        }
        let mut data = json!({ "type": CHECKPOINT, "messages": &transcript[saved..] });
        if let Some(segment) = self.segment {
            data["segment"] = segment.into();
        }
        // Losing it only costs a retry.
        if self.queue.append_event(self.job, &data).await.is_ok() {
            self.saved.store(transcript.len(), Ordering::Relaxed);
        } else {
            tracing::error!("a design job could not store its progress");
        }
    }
}

/// What the person is told the job is doing: steps only move forward.
#[derive(Default)]
pub(super) struct Progress {
    reached: u32,
    said: String,
    /// How many writes each file has had.
    writes: HashMap<String, usize>,
}

impl Progress {
    pub(super) async fn report(&mut self, queue: &Queue, job: Uuid, step: u32, label: &str) {
        if step <= self.reached && label == self.said {
            return;
        }
        self.reached = self.reached.max(step);
        label.clone_into(&mut self.said);
        let data =
            json!({ "type": "progress", "step": self.reached, "total": STEPS, "label": label });
        if queue.append_event(job, &data).await.is_err() {
            tracing::error!("a design job could not report its progress");
        }
    }

    pub(super) fn of(&mut self, name: &str, arguments: &str) -> (u32, String) {
        let path = serde_json::from_str::<Value>(arguments)
            .ok()
            .and_then(|value| {
                value["path"]
                    .as_str()
                    .map(|p| p.chars().take(100).collect())
            })
            .unwrap_or_else(|| "el diseño".to_owned());
        if name == "read_design_file" {
            return (1, format!("Leyendo {path}"));
        }
        if !name.ends_with("_design_file") {
            return (1, "Leyendo la skill".to_owned());
        }
        let nth = self.writes.entry(path.clone()).or_default();
        *nth += 1;
        let again = if *nth > 1 {
            format!(" (cambio {nth})")
        } else {
            String::new()
        };
        (2, format!("Escribiendo {path}{again}"))
    }
}

/// The tools under another name, for the sub-turn that has none.
pub(super) struct NoTools;

impl Tools for NoTools {
    fn specs(&self) -> &[ToolSpec] {
        &[]
    }

    async fn run(&self, _: &str, _: Value) -> Result<Value, prdm_agent::ToolError> {
        Err(prdm_agent::ToolError::new("unknown_tool", "no tools here"))
    }
}
