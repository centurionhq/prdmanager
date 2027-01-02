//! One turn (`run-turn.ts`): quota reserved and reconciled, history replayed, heartbeat, and the transcript
//! saved as the turn goes, so a restart loses no more than what was being written.

use std::{
    future::Future,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex, PoisonError,
    },
    time::Duration,
};

use serde_json::Value;
use tokio::time::Instant;
use tracing::Instrument;

use crate::{
    agent_loop::{run_agent_loop, Limits, LoopInput, LoopResult},
    event::{Event, FinishReason},
    fence::fence_design_context,
    history::{self, seal_replayed_history, tool_call_sequence_issues, with_valid_arguments},
    hooks::{Checkpoint, Hooks},
    llm::{Caller, Llm, Meter, ReasoningEffort},
    message::{Message, Role, Usage},
    signal::{AbortReason, Signal},
    tools::Tools,
};

/// How often the stream says "still here" while the model thinks.
const HEARTBEAT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuotaError {
    OrganizationExceeded,
    GlobalExceeded,
    Unavailable,
}

/// What the provider reported beside the totals.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TokenBreakdown {
    pub cache_hit_tokens: u64,
    pub cache_miss_tokens: u64,
    pub reasoning_tokens: u64,
}

/// A failed write. Only a code that is safe to log: a database's message carries what was being written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoreError(pub String);

/// The daily token quota of the organization and of the platform.
pub trait Quota: Send + Sync {
    /// Reserves before the model is called, so concurrent turns cannot exceed it.
    fn reserve(&self, tokens: u64) -> impl Future<Output = Result<(), QuotaError>> + Send;

    /// Turns the reservation into what was actually spent.
    fn reconcile(
        &self,
        reserved: u64,
        actual: u64,
        breakdown: TokenBreakdown,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;
}

/// The saved messages of one conversation.
pub trait Transcript: Send + Sync {
    /// Appends in order; `finish_reason` belongs to the last one.
    fn append(
        &self,
        messages: &[Message],
        finish_reason: Option<FinishReason>,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;
}

/// What a route knows about a turn.
#[derive(Clone, Debug, Default)]
pub struct Prepared {
    pub system_prompt: String,
    /// The saved conversation, oldest first.
    pub prior: Vec<Message>,
    /// The person's message: saved, and the last thing the model reads.
    pub user_message: String,
    /// What changes from turn to turn, sent before the message and never saved.
    pub turn_context: Option<String>,
    /// Sent before the model is called.
    pub opening_events: Vec<Value>,
}

pub struct TurnDeps<'a, L, T, H, Q, S> {
    pub llm: &'a L,
    pub tools: &'a T,
    pub hooks: &'a H,
    pub quota: &'a Q,
    pub transcript: &'a S,
    pub caller: Caller,
    pub model: Option<String>,
    /// Reserved, and the turn's ceiling.
    pub reservation_tokens: u64,
    /// `max_tokens_per_turn` is taken from the reservation.
    pub limits: Limits,
    pub reasoning_effort: Option<ReasoningEffort>,
    pub signal: Signal,
    /// The meter of the hooks' sub-turns (see [`crate::Metered`]).
    pub side: Meter,
}

#[derive(Debug, PartialEq, Eq)]
pub enum BeginError<E> {
    Quota(QuotaError),
    Prepare(E),
    Store(StoreError),
}

#[derive(Debug)]
pub struct TurnOutcome {
    pub finish_reason: FinishReason,
    pub charged_tokens: u64,
}

pub struct ReadyTurn<'a, L, T, H, Q, S> {
    deps: TurnDeps<'a, L, T, H, Q, S>,
    messages: Vec<Message>,
    opening: Vec<Value>,
}

/// What of a saved message goes back to the model.
fn replayed(row: Message) -> Message {
    let content = if row.role == Role::User {
        fence_design_context(&row.content)
    } else {
        row.content
    };
    let mut message = Message::new(row.role, content);
    message.tool_calls = row
        .tool_calls
        .into_iter()
        .map(with_valid_arguments)
        .collect();
    message.tool_call_id = row.tool_call_id;
    message.name = row.name;
    // A call that failed keeps its arguments when the history is resent.
    message.tool_ok = row.tool_ok;
    message.reasoning_content = row.reasoning_content;
    message
}

/// Reserves the quota, asks for the turn and saves the person's message. Nothing has been streamed yet, so
/// what fails here is answered as an ordinary error, with the reservation given back.
///
/// # Errors
/// No quota left, `prepare` failed or the message could not be saved.
pub async fn begin_turn<L, T, H, Q, S, E>(
    deps: TurnDeps<'_, L, T, H, Q, S>,
    prepare: impl Future<Output = Result<Prepared, E>>,
) -> Result<ReadyTurn<'_, L, T, H, Q, S>, BeginError<E>>
where
    Q: Quota,
    S: Transcript,
{
    let reserved = deps.reservation_tokens;
    deps.quota
        .reserve(reserved)
        .await
        .map_err(BeginError::Quota)?;
    let saved = async {
        let turn = prepare.await.map_err(BeginError::Prepare)?;
        let user = [Message::user(turn.user_message.clone())];
        deps.transcript
            .append(&user, None)
            .await
            .map_err(BeginError::Store)?;
        Ok(turn)
    }
    .await;
    let turn = match saved {
        Ok(turn) => turn,
        Err(error) => {
            reconcile(deps.quota, reserved, 0, TokenBreakdown::default()).await;
            return Err(error);
        }
    };
    let prior = turn
        .prior
        .into_iter()
        // A turn stopped before it said anything is saved empty, to say how it ended: not for the model.
        .filter(|m| m.role != Role::Assistant || !m.content.is_empty() || !m.tool_calls.is_empty())
        .map(replayed)
        .collect();
    let mut messages = vec![Message::system(turn.system_prompt)];
    messages.extend(seal_replayed_history(prior));
    messages.extend(turn.turn_context.map(Message::user));
    messages.push(Message::user(fence_design_context(&turn.user_message)));
    Ok(ReadyTurn {
        deps,
        messages,
        opening: turn.opening_events,
    })
}

async fn reconcile<Q: Quota>(quota: &Q, reserved: u64, actual: u64, breakdown: TokenBreakdown) {
    if let Err(StoreError(code)) = quota.reconcile(reserved, actual, breakdown).await {
        tracing::error!(code, "the token quota could not be reconciled");
    }
}

fn breakdown<'a>(usages: impl Iterator<Item = &'a Usage>) -> TokenBreakdown {
    usages.fold(TokenBreakdown::default(), |sum, usage| TokenBreakdown {
        cache_hit_tokens: sum.cache_hit_tokens + usage.cache_hit_tokens.unwrap_or(0),
        cache_miss_tokens: sum.cache_miss_tokens + usage.cache_miss_tokens.unwrap_or(0),
        reasoning_tokens: sum.reasoning_tokens + usage.reasoning_tokens.unwrap_or(0),
    })
}

/// How many of the turn's messages are already saved.
struct Saver<'a, S> {
    transcript: &'a S,
    saved: AtomicUsize,
}

impl<S: Transcript> Saver<'_, S> {
    async fn persist(
        &self,
        produced: &[Message],
        finish: Option<FinishReason>,
    ) -> Result<(), StoreError> {
        let saved = self.saved.load(Ordering::Relaxed);
        let pending = &produced[saved.min(produced.len())..];
        // With everything saved, an empty message carries how the turn ended.
        let carrier = [Message::assistant("")];
        let pending = if finish.is_some() && pending.is_empty() && saved > 0 {
            &carrier[..]
        } else {
            pending
        };
        if pending.is_empty() {
            return Ok(());
        }
        self.transcript.append(pending, finish).await?;
        self.saved.store(saved + pending.len(), Ordering::Relaxed);
        Ok(())
    }
}

impl<S: Transcript> Checkpoint for Saver<'_, S> {
    // Mid-turn a failed save is only logged: the next one, or the last, writes it.
    async fn save(&self, new_messages: &[Message]) {
        if let Err(StoreError(code)) = self.persist(new_messages, None).await {
            tracing::warn!(code, "the agent transcript could not be saved yet");
        }
    }
}

/// Runs the loop with what a route adds around it: preamble, its own events and how it ended.
async fn stream<L: Llm, T: Tools, H: Hooks, Q, S: Transcript>(
    deps: TurnDeps<'_, L, T, H, Q, S>,
    mut messages: Vec<Message>,
    saver: &Saver<'_, S>,
    send: &(impl Fn(Event) + Sync),
) -> LoopResult {
    let (hooks, signal) = (deps.hooks, deps.signal.clone());
    if !signal.aborted() {
        if let Some(preamble) = hooks.preamble(&signal).instrument(deps.caller.span()).await {
            messages.insert(messages.len() - 1, preamble);
        }
    }
    let input = LoopInput {
        llm: deps.llm,
        tools: deps.tools,
        hooks,
        checkpoint: saver,
        messages,
        caller: deps.caller,
        model: deps.model,
        limits: Limits {
            max_tokens_per_turn: deps.reservation_tokens,
            ..deps.limits
        },
        reasoning_effort: deps.reasoning_effort,
        signal: deps.signal,
        side: deps.side,
    };
    let send_all = |events: Vec<Value>| {
        for event in events {
            send(Event::Custom(event));
        }
    };
    run_agent_loop(input, &mut |event| {
        if let Event::Done { finish_reason } = event {
            // Nothing is said after `done`: what was queued on the way to it goes first.
            send_all(hooks.drain_events());
            let how = ending(finish_reason, &signal);
            send_all(hooks.closing_events(how));
            send(Event::Done { finish_reason: how });
        } else {
            send(event);
        }
        send_all(hooks.drain_events());
    })
    .await
}

/// A turn the shutdown cut was not stopped by the person.
fn ending(reason: FinishReason, signal: &Signal) -> FinishReason {
    match (reason, signal.reason()) {
        (FinishReason::Aborted, Some(AbortReason::Restart)) => FinishReason::Interrupted,
        _ => reason,
    }
}

async fn heartbeat(send: &(impl Fn(Event) + Sync)) {
    let started = Instant::now();
    let mut ticks = tokio::time::interval_at(started + HEARTBEAT, HEARTBEAT);
    loop {
        ticks.tick().await;
        let elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        send(Event::Heartbeat { elapsed_ms });
    }
}

impl<L: Llm, T: Tools, H: Hooks, Q: Quota, S: Transcript> ReadyTurn<'_, L, T, H, Q, S> {
    /// Runs the turn to its end, emitting the events of the stream. It does not fail: a reader that went
    /// away is `emit`'s to ignore, and the turn is saved all the same.
    pub async fn run(self, emit: &mut (dyn FnMut(Event) + Send)) -> TurnOutcome {
        let Self {
            deps,
            messages,
            opening,
        } = self;
        let out = Mutex::new(emit);
        let send = |event: Event| (out.lock().unwrap_or_else(PoisonError::into_inner))(event);

        // Logged rather than refused: a history defect is not worth an outage.
        let resent = history::bound_messages_for_resend(
            &messages,
            history::DEFAULT_MAX_HISTORY_MESSAGES,
            history::DEFAULT_MAX_HISTORY_TOKENS,
            None,
        );
        let issues = tool_call_sequence_issues(&resent);
        if !issues.is_empty() {
            tracing::warn!(
                ?issues,
                "replayed agent history violates the tool-call sequence invariant"
            );
        }
        for event in opening {
            send(Event::Custom(event));
        }

        let saver = Saver {
            transcript: deps.transcript,
            saved: AtomicUsize::new(0),
        };
        let (quota, reserved) = (deps.quota, deps.reservation_tokens);
        let (signal, side) = (deps.signal.clone(), deps.side.clone());
        let result = tokio::select! {
            result = stream(deps, messages, &saver, &send) => result,
            () = heartbeat(&send) => unreachable!("the heartbeat never ends"),
        };

        let finish_reason = ending(result.finish_reason, &signal);
        let mut new_messages = result.new_messages;
        // How it ended rides on a message: stopped or failed before there was one, an empty one carries it.
        if matches!(
            finish_reason,
            FinishReason::Aborted | FinishReason::Interrupted | FinishReason::Error
        ) && new_messages.is_empty()
        {
            new_messages.push(Message::assistant(""));
        }
        let usages = side.usages();
        let spent = breakdown(
            new_messages
                .iter()
                .filter_map(|m| m.usage.as_ref())
                .chain(&usages),
        );
        reconcile(quota, reserved, result.charged_tokens, spent).await;

        if let Err(StoreError(code)) = saver.persist(&new_messages, Some(finish_reason)).await {
            tracing::error!(code, "the agent transcript could not be saved");
            send(Event::Error {
                code: "transcript_not_saved",
                message: "No se pudo guardar este turno.".into(),
            });
        }
        TurnOutcome {
            finish_reason,
            charged_tokens: result.charged_tokens,
        }
    }
}
