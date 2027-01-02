//! A turn of Construir (`construir/turn.ts` and `api/construir-cards.ts`): a typed message, or the answer
//! to the pending card. It runs on its own task: a reader that goes away does not stop it.
//!
//! Turns that are about a design are still Node's: it holds the design tools. So is what answers a card
//! only those tools leave.

use std::{
    collections::BTreeMap,
    convert::Infallible,
    sync::{Arc, OnceLock},
};

use axum::{
    body::Body,
    http::{header, request::Parts, HeaderMap},
    response::{IntoResponse, Response},
};
use prdm_agent::{
    begin_turn, history::ResendStep, sse_frame, CallOptions, Caller, Event, FinishReason, Hooks,
    Limits, Message, Meter, Metered, Prepared, Signal, Tools as _, Transcript as _, TurnDeps,
    TurnGuard,
};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use super::{
    cards::{self, Answer},
    compose::{self, DesignScope, Preference, TurnBlock},
    design, requirements, research,
    tools::{ConstruirTools, Events, Scope},
    turn_log::{fingerprint, TurnLog},
};
use crate::{
    agent::{
        routes,
        store::{DailyQuota, Transcript},
        Shared,
    },
    auth::{ProjectAccess, SessionAuth},
    derived,
    error::ApiError,
    livedoc::Doc,
    quotas,
    state::AppState,
};

/// How far the cut of a long conversation moves at a time, so that its head stays in the cache.
const RESEND_STEP: ResendStep = ResendStep {
    tokens: 25_000,
    messages: 16,
};

/// What the person sent.
pub(super) struct Said {
    pub(super) message: String,
    pub(super) preferred_kind: Option<String>,
    pub(super) section: Option<String>,
    pub(super) files: Vec<String>,
    /// What the person had selected on the canvas.
    pub(super) target: Option<design::Target>,
    /// The design system the person has open.
    pub(super) design_system: Option<String>,
}

pub(super) enum Asked {
    Message(Said),
    Card { card: Value, answer: Answer },
}

/// The conversation as it is before the turn.
pub(super) struct Conversation {
    pub(super) id: Uuid,
    pub(super) document: Option<String>,
    pub(super) card: Option<Value>,
}

/// What a turn learns while it is prepared, which its tools and hooks read after.
#[derive(Default)]
struct Learned {
    research: OnceLock<String>,
    /// The fingerprint of the instructions of this turn.
    instructions: OnceLock<String>,
}

struct TurnHooks<'a> {
    shared: &'a Shared,
    scope: Scope,
    events: Events,
    learned: Arc<Learned>,
    side: Meter,
}

impl TurnHooks<'_> {
    async fn document(&self) -> Option<Doc> {
        let doc_id = self.scope.doc_id.get()?;
        let (state, access) = (self.scope.state.clone(), self.scope.access.clone());
        Doc::find(state, access, doc_id).await.ok()
    }

    fn model(&self) -> Metered<'_, prdm_agent::deepseek::DeepSeek> {
        Metered {
            llm: &self.shared.llm,
            meter: self.side.clone(),
        }
    }
}

impl Hooks for TurnHooks<'_> {
    fn call_options(&self, _call: u32) -> CallOptions {
        CallOptions {
            no_tool_calls: self.scope.design.talks_only(),
            ..CallOptions::default()
        }
    }

    fn check_tool(&self) -> Option<&str> {
        Some("check_requirements")
    }

    async fn verify(&self) -> Option<Value> {
        let doc = self.document().await?;
        let found = requirements::check(&doc).await.ok()?;
        self.events
            .push(json!({ "type": "requirements", "requirements": found }));
        Some(found)
    }

    async fn review(&self, signal: &Signal) -> Option<Message> {
        if !self.shared.settings.document_review {
            return None;
        }
        let doc = self.document().await?;
        research::review(&self.model(), &doc, signal).await
    }

    async fn preamble(&self, signal: &Signal) -> Option<Message> {
        let question = self.learned.research.get().map(String::as_str);
        let remembered = &self.shared.remembered;
        research::evidence(&self.model(), &self.scope, remembered, question, signal).await
    }

    fn drain_events(&self) -> Vec<Value> {
        self.events.drain()
    }

    fn closing_events(&self, finish: FinishReason) -> Vec<Value> {
        self.scope.design.closing(finish)
    }
}

/// The list of conversations needs a name for each: the first thing the person said.
fn title_from(message: &str) -> String {
    let line = message.trim().lines().next().unwrap_or_default();
    let mut cleaned = String::new();
    let mut broke = false;
    for c in line.chars() {
        if c <= '\u{1f}' || c == '\u{7f}' {
            if !std::mem::replace(&mut broke, true) {
                cleaned.push(' ');
            }
        } else {
            broke = false;
            cleaned.push(c);
        }
    }
    let mut units = 0;
    let title: String = cleaned
        .trim()
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 80
        })
        .collect();
    if title.is_empty() {
        "Sin título".to_owned()
    } else {
        title
    }
}

/// What a message or an answered card gives the model.
struct Effect {
    message: Said,
    opening: Vec<Value>,
    answered_card: Value,
    research: Option<String>,
    card: Option<Value>,
    /// See [`cards::Made::reply`].
    reply: Option<String>,
}

/// Everything a turn owns.
struct Turn {
    state: AppState,
    shared: Arc<Shared>,
    access: ProjectAccess,
    params: BTreeMap<String, String>,
    parts: Parts,
    conversation: Conversation,
    asked: Asked,
    guard: TurnGuard,
}

/// Starts the turn and answers with its stream, or with what stopped it before there was one.
pub(super) async fn start(
    state: AppState,
    shared: Arc<Shared>,
    access: ProjectAccess,
    params: BTreeMap<String, String>,
    parts: Parts,
    conversation: Conversation,
    asked: Asked,
) -> Result<Response, ApiError> {
    let turn_id = parts
        .headers
        .get("x-construir-turn")
        .and_then(|value| value.to_str().ok())
        .filter(|id| routes::turn_id(id))
        .unwrap_or_default();
    let guard = shared
        .settings
        .turns
        .begin(&access.user_id, &conversation.id.to_string(), turn_id)
        .map_err(|refusal| routes::refused(&refusal))?;
    let (ready, started) = oneshot::channel();
    let (frames, mut stream) = mpsc::unbounded_channel::<String>();
    let turn = Turn {
        state,
        shared,
        access,
        params,
        parts,
        conversation,
        asked,
        guard,
    };
    tokio::spawn(run(turn, ready, frames));
    started.await.map_err(ApiError::internal)??;

    let body = futures_util::stream::poll_fn(move |context| {
        stream
            .poll_recv(context)
            .map(|frame| frame.map(Ok::<_, Infallible>))
    });
    Ok((
        [
            (header::CONTENT_TYPE, "text/event-stream"),
            (header::CACHE_CONTROL, "no-cache, no-transform"),
            (header::HeaderName::from_static("x-accel-buffering"), "no"),
        ],
        Body::from_stream(body),
    )
        .into_response())
}

/// Claims the card, does what it asked for and says what follows. Nothing created gives the card back,
/// so the person can try again.
async fn answer(
    by: cards::Answering<'_>,
    parts: Parts,
    conversation: &Conversation,
    card: Value,
    answer: Answer,
) -> Result<Effect, ApiError> {
    let (state, access) = (by.state, by.access);
    let mut tx = state.tenant(&access.org_id).await?;
    let claimed = sqlx::query(
        "UPDATE agent_conversations SET card = NULL WHERE id = $1 AND card->>'id' = $2",
    )
    .bind(conversation.id)
    .bind(card["id"].as_str())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    if claimed.rows_affected() == 0 {
        return Err(cards::not_pending());
    }
    let made = cards::apply(by, parts, &card, answer).await;
    match made {
        Ok(made) => Ok(Effect {
            answered_card: made.answered_card.unwrap_or_else(|| card.clone()),
            message: Said {
                message: made.user_message,
                preferred_kind: None,
                section: None,
                files: Vec::new(),
                target: None,
                design_system: None,
            },
            opening: made.opening,
            research: made.research,
            card: made.card,
            reply: made.reply,
        }),
        Err(cards::Failed::NothingMade(error)) => {
            let mut tx = state.tenant(&access.org_id).await?;
            sqlx::query("UPDATE agent_conversations SET card = $2 WHERE id = $1")
                .bind(conversation.id)
                .bind(&card)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            Err(error)
        }
        Err(cards::Failed::Made(error)) => Err(error),
    }
}

/// Leaves `card` as the pending one and returns the event that shows it.
async fn leave_card(scope: &Scope, card: Value) -> Result<Value, ApiError> {
    let mut tx = scope.state.tenant(&scope.access.org_id).await?;
    sqlx::query("UPDATE agent_conversations SET card = $2 WHERE id = $1")
        .bind(scope.conversation)
        .bind(&card)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(json!({ "type": "card", "card": card }))
}

/// A turn the server answers alone: what the person confirmed and its words are saved and streamed, with
/// no model asked and no quota taken.
async fn queued(
    scope: &Scope,
    transcript: &Transcript,
    made: Result<Effect, ApiError>,
    reply: &str,
    ready: oneshot::Sender<Result<(), ApiError>>,
    frames: mpsc::UnboundedSender<String>,
) {
    let saved = async {
        let effect = made?;
        let reply = effect.reply.as_deref().unwrap_or(reply).to_owned();
        let mut opening = effect.opening;
        if let Some(card) = effect.card {
            opening.push(leave_card(scope, card).await?);
        }
        let said = [
            Message::user(effect.message.message),
            Message::assistant(reply.as_str()),
        ];
        transcript
            .append(&said, Some(FinishReason::Stop))
            .await
            .map_err(|error| ApiError::internal(error.0))?;
        Ok::<_, ApiError>((opening, reply))
    };
    let (opening, reply) = match saved.await {
        Ok(saved) => saved,
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    };
    let _ = ready.send(Ok(()));
    let events = opening.into_iter().map(Event::Custom).chain([
        Event::MessageStart,
        Event::Token { text: reply },
        Event::Done {
            finish_reason: FinishReason::Stop,
        },
    ]);
    for event in events {
        let _ = frames.send(sse_frame(&event));
    }
    transcript.touch().await;
}

/// `prepareConstruirTurn`.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
async fn prepare(
    scope: &Scope,
    params: &BTreeMap<String, String>,
    transcript: &Transcript,
    learned: &Learned,
    today: String,
    effect: Effect,
) -> Result<Prepared, ApiError> {
    let (state, access) = (&scope.state, &scope.access);
    if let Some(question) = effect.research {
        let _ = learned.research.set(question);
    }
    let project = derived::project(state, &access.org_id, &access.project_id).await?;
    let said = effect.message;
    // What it points at is checked before the model is called.
    let info = design::resolve(
        state,
        access,
        scope.conversation,
        said.target.as_ref(),
        &said.message,
    )
    .await?;
    let open = match &said.design_system {
        Some(id) => Some(
            design::open_system(state, access, id)
                .await?
                .ok_or_else(|| {
                    ApiError::not_found_because("no such design system in this project")
                })?,
        ),
        None => None,
    };
    let (designs, selected) = info.context(state, access).await?;

    let mut tx = state.tenant(&access.org_id).await?;
    // A new message, typed or from the card, leaves no question pending.
    let (title, plan, doc_id): (Option<String>, Option<Value>, Option<String>) = sqlx::query_as(
        "UPDATE agent_conversations c SET card = NULL, title = coalesce(title, $2) WHERE id = $1 \
         RETURNING title, plan, (SELECT d.doc_id FROM documents d WHERE d.id = c.document_id)",
    )
    .bind(scope.conversation)
    .bind(title_from(&said.message))
    .fetch_one(&mut *tx)
    .await?;
    drop(title);
    let preferences: Vec<(String, String)> = sqlx::query_as(
        "SELECT id::text, text FROM project_preferences \
         WHERE org_id = $1 AND project_id = $2::uuid ORDER BY created_at, id",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;

    let mut document = Value::Null;
    let mut required = Value::Null;
    let mut screens = None;
    if let Some(doc_id) = doc_id {
        screens = design::approved::screens(state, access, &doc_id).await?;
        let doc = Doc::find(state.clone(), access.clone(), &doc_id).await?;
        let _ = scope.doc_id.set(doc_id);
        document = json!({
            "docId": doc.row.doc_id,
            "kind": doc.row.kind,
            "workflowState": doc.row.workflow_state,
            "title": doc.row.title,
        });
        // Context, not a gate: a document that cannot be checked just travels without it.
        required = requirements::check(&doc).await.unwrap_or(Value::Null);
    }
    let design_scope = (info.scope.is_some() || info.ambiguous).then(|| DesignScope {
        design_id: info.scope.map(|id| id.to_string()),
        implicit: said.target.is_none(),
    });
    let info = design::Info {
        files: said.files.clone(),
        ..info
    };
    let _ = scope.design.info.set(info);
    let param = |name: &str| params.get(name).map_or("", String::as_str);
    let turn = TurnBlock {
        today,
        preferred_kind: said.preferred_kind,
        plan: plan.unwrap_or(Value::Null),
        section: said.section.filter(|_| !document.is_null()),
        document,
        requirements: required,
        answered_card: effect.answered_card,
        designs,
        design_scope,
        selected_element: selected,
        open_design_system: open.unwrap_or(Value::Null),
        attached_files: said.files,
        preferences: preferences
            .into_iter()
            .map(|(id, text)| Preference { id, text })
            .collect(),
    };
    let mut opening = effect.opening;
    if let Some(card) = effect.card {
        // The next card of the errand: the turn only talks about it.
        opening.push(leave_card(scope, card).await?);
        scope.design.talk_only();
    }
    let system_prompt = compose::system(&json!({
        "name": project.name,
        "slug": param("project_slug"),
        "orgSlug": param("org_slug"),
    }));
    let _ = learned.instructions.set(fingerprint(&system_prompt));
    Ok(Prepared {
        system_prompt,
        prior: transcript.history().await?,
        user_message: said.message,
        turn_context: Some(match screens {
            Some(screens) => format!("{}\n\n{screens}", compose::turn_context(&turn)),
            None => compose::turn_context(&turn),
        }),
        opening_events: opening,
    })
}

#[allow(clippy::too_many_lines)]
async fn run(
    turn: Turn,
    ready: oneshot::Sender<Result<(), ApiError>>,
    frames: mpsc::UnboundedSender<String>,
) {
    let Turn {
        state,
        shared,
        access,
        params,
        parts,
        conversation,
        asked,
        guard,
    } = turn;
    let headers: HeaderMap = parts.headers.clone();
    let day = quotas::today();
    let quota = DailyQuota {
        pool: state.pool().clone(),
        org: access.org_id.clone(),
        limits: shared.settings.limits,
        day,
    };
    let transcript = Transcript::of(state.pool().clone(), access.org_id.clone(), conversation.id);
    let scope = Scope {
        state: state.clone(),
        access: access.clone(),
        slug: params.get("project_slug").cloned().unwrap_or_default(),
        conversation: conversation.id,
        doc_id: Arc::default(),
        design: Arc::default(),
        org_slug: params.get("org_slug").cloned().unwrap_or_default(),
    };
    let events = Events::default();
    let learned = Arc::new(Learned::default());
    let side = Meter::default();
    let tools = ConstruirTools::new(scope.clone(), events.clone(), None);
    let hooks = TurnHooks {
        shared: &shared,
        scope: scope.clone(),
        events,
        learned: learned.clone(),
        side: side.clone(),
    };
    let limits = Limits {
        max_completion_tokens: prdm_agent::deepseek::MAX_OUTPUT_TOKENS,
        max_continuations: routes::MAX_CONTINUATIONS,
        resend_step: Some(RESEND_STEP),
        continue_instruction: routes::CONTINUE_INSTRUCTION.into(),
        ..Limits::default()
    };
    let deps = TurnDeps {
        llm: &shared.llm,
        tools: &tools,
        hooks: &hooks,
        quota: &quota,
        transcript: &transcript,
        caller: Caller {
            agent: "construir",
            id: format!("{}/{}", conversation.id, Uuid::new_v4()),
        },
        model: shared.settings.model.clone(),
        reservation_tokens: u64::try_from(shared.settings.reservation_tokens).unwrap_or_default(),
        limits,
        reasoning_effort: None,
        signal: guard.signal.clone(),
        side: side.clone(),
    };
    if let Asked::Card { card, answer: with } = &asked {
        if let Some(reply) = cards::queued_reply(card, with) {
            let by = cards::Answering {
                state: &state,
                access: &access,
                conversation: conversation.id,
                slug: &scope.org_slug,
                limits: shared.settings.limits,
            };
            let Asked::Card { card, answer: with } = asked else {
                unreachable!("just matched")
            };
            let made = answer(by, parts, &conversation, card, with).await;
            return queued(&scope, &transcript, made, reply, ready, frames).await;
        }
    }
    let prepared = async {
        let effect = match asked {
            Asked::Message(message) => Effect {
                message,
                opening: Vec::new(),
                answered_card: Value::Null,
                research: None,
                card: None,
                reply: None,
            },
            Asked::Card { card, answer: with } => {
                let by = cards::Answering {
                    state: &state,
                    access: &access,
                    conversation: conversation.id,
                    slug: &scope.org_slug,
                    limits: shared.settings.limits,
                };
                answer(by, parts, &conversation, card, with).await?
            }
        };
        let today = day.format("%Y-%m-%d").to_string();
        prepare(&scope, &params, &transcript, &learned, today, effect).await
    };
    let started = match Box::pin(begin_turn(deps, prepared)).await {
        Ok(started) => started,
        Err(error) => {
            drop(guard);
            let _ = ready.send(Err(routes::refusal(error)));
            return;
        }
    };
    let _ = ready.send(Ok(()));
    let auth = SessionAuth::from_ref_state(&state);
    let mut log = TurnLog::default();
    // A reader that went away is ignored: the turn is saved all the same.
    let mut emit = |event| {
        log.see(&event);
        let _ = frames.send(sse_frame(&event));
    };
    tokio::select! {
        _ = started.run(&mut emit) => {}
        never = routes::watch_session(&auth, &headers, &shared, &access.user_id) => match never {},
    }
    let offered: Vec<_> = tools.specs().iter().map(|spec| &spec.definition).collect();
    let instructions = learned.instructions.get().map_or("", String::as_str);
    let span = tracing::info_span!("chat_turn", conversation = %conversation.id);
    span.in_scope(|| log.write(&side.usages(), instructions, &offered));
    transcript.touch().await;
    // Freed before the stream closes, so the next message is not refused.
    drop(guard);
}
