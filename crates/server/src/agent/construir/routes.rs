//! `POST .../messages`, `.../card` and `.../stop` of a conversation. They are mounted outside the
//! gateway's layers, because a turn that is about a design is relayed to Node as it came and answered as
//! Node sent it; what is answered here is finished here.

use std::{collections::BTreeMap, sync::Arc};

use axum::{
    body::{to_bytes, Body},
    extract::{FromRequestParts, Path, Request, State},
    http::request::Parts,
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde_json::{json, Value};

use super::{
    cards, design, require_construir,
    turn::{self, Asked, Conversation, Said},
    uuid_param,
};
use crate::{
    agent::{relay, routes, Shared},
    api::{finish, SecurityHeaders},
    auth::ProjectAccess,
    construir::{cards::CARD, schema::js_trim},
    error::ApiError,
    state::AppState,
};

const MAX_BODY: usize = 1_048_576;
/// A design system card may carry an archive or text files.
const MAX_CARD_BODY: usize = 2 * 1024 * 1024;
/// `AGENT_USER_MESSAGE_MAX_LENGTH`.
const MAX_MESSAGE: usize = 8 * 1024;
const KINDS: [&str; 7] = ["BC", "PRD", "MRD", "FR", "SDD", "ADR", "ART"];
const MAX_FILES: usize = 5;

type Params = Path<BTreeMap<String, String>>;

/// Who may answer a turn from here, and how its requests go to Node.
#[derive(Clone)]
pub(super) struct Gate {
    shared: Arc<Shared>,
    upstream: relay::Upstream,
    headers: SecurityHeaders,
}

/// What a handler of this module found to do.
enum Outcome {
    Answered(Response),
    Node(Parts, axum::body::Bytes),
}

fn invalid_body() -> ApiError {
    ApiError::validation("invalid body")
}

async fn read(
    state: &AppState,
    request: Request,
    limit: usize,
) -> Result<(Parts, axum::body::Bytes, ProjectAccess), ApiError> {
    let (mut parts, body) = request.into_parts();
    let access = ProjectAccess::from_request_parts(&mut parts, state).await?;
    require_construir(&access)?;
    let body = to_bytes(body, limit).await.map_err(|_| invalid_body())?;
    Ok((parts, body, access))
}

/// What a conversation has to do with designs.
#[derive(Clone, Copy)]
struct Designs {
    /// It has some of its own.
    own: bool,
    /// It writes a blueprint of a project that has, whose approved screens the turn cites.
    cites: bool,
}

/// The person's own conversation, with what decides who answers it.
async fn conversation(
    state: &AppState,
    access: &ProjectAccess,
    params: &BTreeMap<String, String>,
) -> Result<(Conversation, Designs), ApiError> {
    let id = uuid_param(params, "conversation_id")?;
    let mut tx = state.tenant(&access.org_id).await?;
    let found: Option<(Option<String>, Option<Value>, bool, bool)> = sqlx::query_as(
        "SELECT d.doc_id, c.card, \
                EXISTS(SELECT 1 FROM design_projects p WHERE p.conversation_id = c.id), \
                coalesce(d.kind IN ('SDD', 'ADR') \
                    AND EXISTS(SELECT 1 FROM design_projects p WHERE p.project_id = c.project_id), false) \
         FROM agent_conversations c LEFT JOIN documents d ON d.id = c.document_id \
         WHERE c.org_id = $1 AND c.project_id = $2::uuid AND c.id = $3 AND c.owner_id = $4 \
           AND c.origin = 'construir'",
    )
    .bind(&access.org_id)
    .bind(&access.project_id)
    .bind(id)
    .bind(&access.user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (document, card, own, cites) = found.ok_or_else(ApiError::not_found)?;
    // Read as Node reads it, its keys in the order of the schema.
    let card = card.as_ref().and_then(&*CARD);
    let conversation = Conversation { id, document, card };
    Ok((conversation, Designs { own, cites }))
}

/// `sendConstruirMessageInputSchema`; `None` in the second place when the turn is about a design.
fn said(body: &[u8]) -> Result<(Said, bool), ApiError> {
    let body: Value = serde_json::from_slice(body).map_err(|_| invalid_body())?;
    let body = body.as_object().ok_or_else(invalid_body)?;
    let within = |text: &str, max: usize| (1..=max).contains(&text.encode_utf16().count());
    let optional = |name: &str| match body.get(name) {
        None => Ok(None),
        Some(value) => value.as_str().map(Some).ok_or_else(invalid_body),
    };
    let message = body
        .get("message")
        .and_then(Value::as_str)
        .filter(|message| within(message, MAX_MESSAGE))
        .ok_or_else(invalid_body)?;
    let preferred_kind = optional("preferredKind")?;
    let section = optional("section")?;
    if preferred_kind.is_some_and(|kind| !KINDS.contains(&kind))
        || section
            .is_some_and(|title| !within(title, 200) || title.chars().any(|c| c.is_ascii_control()))
    {
        return Err(invalid_body());
    }
    let file = |name: &Value| {
        name.as_str()
            .filter(|name| {
                (1..=100).contains(&name.len())
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_. -".contains(&b))
            })
            .map(str::to_owned)
    };
    let files = match body.get("files") {
        None => Vec::new(),
        Some(files) => files
            .as_array()
            .filter(|files| files.len() <= MAX_FILES)
            .and_then(|files| files.iter().map(file).collect::<Option<Vec<_>>>())
            .ok_or_else(invalid_body)?,
    };
    let pointed = match body.get("target") {
        None => None,
        Some(value) => Some(design::target(value).ok_or_else(invalid_body)?),
    };
    let design_system = optional("designSystemId")?;
    if design_system.is_some_and(|id| !within(id, 100)) {
        return Err(invalid_body());
    }
    let design = body.contains_key("target") || body.contains_key("designSystemId");
    let said = Said {
        message: message.to_owned(),
        preferred_kind: preferred_kind.map(str::to_owned),
        section: section.map(str::to_owned),
        files,
        target: pointed,
        design_system: design_system.map(str::to_owned),
    };
    Ok((said, design))
}

impl Gate {
    pub(super) fn new(
        shared: Arc<Shared>,
        upstream: relay::Upstream,
        headers: SecurityHeaders,
    ) -> Self {
        Self {
            shared,
            upstream,
            headers,
        }
    }

    async fn message(
        &self,
        state: &AppState,
        params: BTreeMap<String, String>,
        request: Request,
    ) -> Result<Outcome, ApiError> {
        let (parts, body, access) = read(state, request, MAX_BODY).await?;
        let (message, design) = said(&body)?;
        let (conversation, designs) = conversation(state, &access, &params).await?;
        if (design || designs.own || designs.cites) && !self.shared.settings.design_turns {
            return Ok(Outcome::Node(parts, body));
        }
        if let Some(limited) = routes::limited(&self.shared, &access.user_id) {
            return Ok(Outcome::Answered(limited));
        }
        let (state, shared) = (state.clone(), self.shared.clone());
        let asked = Asked::Message(message);
        turn::start(state, shared, access, params, parts, conversation, asked)
            .await
            .map(Outcome::Answered)
    }

    async fn card(
        &self,
        state: &AppState,
        params: BTreeMap<String, String>,
        request: Request,
    ) -> Result<Outcome, ApiError> {
        let (parts, body, access) = read(state, request, MAX_CARD_BODY).await?;
        let given = serde_json::from_slice(&body)
            .ok()
            .and_then(|body| cards::given(&body))
            .ok_or_else(invalid_body)?;
        let (conversation, designs) = conversation(state, &access, &params).await?;
        let card = conversation.card.clone();
        let relayed = (designs.own || designs.cites) && !self.shared.settings.design_turns;
        let answers_designs = self.shared.settings.design_turns;
        if card
            .as_ref()
            .is_some_and(|card| !cards::ours(card, answers_designs))
            || relayed
        {
            return Ok(Outcome::Node(parts, body));
        }
        if let Some(limited) = routes::limited(&self.shared, &access.user_id) {
            return Ok(Outcome::Answered(limited));
        }
        let card = card
            .filter(|card| card["id"] == given.card_id.as_str())
            .ok_or_else(cards::not_pending)?;
        let has_document = conversation.document.is_some();
        let answer = cards::resolve(state, &access, &card, &given, has_document).await?;
        let (state, shared) = (state.clone(), self.shared.clone());
        let asked = Asked::Card { card, answer };
        turn::start(state, shared, access, params, parts, conversation, asked)
            .await
            .map(Outcome::Answered)
    }

    async fn stop(
        &self,
        state: &AppState,
        params: BTreeMap<String, String>,
        request: Request,
    ) -> Result<Outcome, ApiError> {
        let (parts, body, access) = read(state, request, MAX_BODY).await?;
        let asked: Value = serde_json::from_slice(&body).map_err(|_| invalid_body())?;
        let turn = asked
            .as_object()
            .filter(|asked| asked.len() == 1)
            .and_then(|asked| asked.get("turnId")?.as_str())
            .map(js_trim)
            .filter(|id| routes::turn_id(id))
            .ok_or_else(invalid_body)?;
        let (conversation, _) = conversation(state, &access, &params).await?;
        let stopped = self
            .shared
            .settings
            .turns
            .stop(&access.user_id, &conversation.id.to_string(), turn)
            .await;
        // With the turns over designs off, it may be one that Node is running.
        if !stopped && !self.shared.settings.design_turns {
            return Ok(Outcome::Node(parts, body));
        }
        let answer = Json(json!({ "stopped": stopped })).into_response();
        Ok(Outcome::Answered(answer))
    }

    async fn close(&self, outcome: Result<Outcome, ApiError>) -> Response {
        let answered = match outcome {
            Ok(Outcome::Answered(response)) => response,
            Ok(Outcome::Node(parts, body)) => {
                let request = Request::from_parts(parts, Body::from(body));
                return relay::send(self.upstream.clone(), request).await;
            }
            Err(error) => error.into_response(),
        };
        finish(State(self.headers.clone()), answered).await
    }
}

pub(super) async fn message(
    State(state): State<AppState>,
    Extension(gate): Extension<Gate>,
    Path(params): Params,
    request: Request,
) -> Response {
    let outcome = gate.message(&state, params.clone(), request).await;
    match outcome {
        // Node's turn holds the person's place here while it runs.
        Ok(Outcome::Node(parts, body)) => {
            let request = Request::from_parts(parts, Body::from(body));
            relay::turn(
                &state,
                &gate.shared,
                gate.upstream.clone(),
                &gate.headers,
                &params,
                request,
            )
            .await
        }
        outcome => gate.close(outcome).await,
    }
}

pub(super) async fn card(
    State(state): State<AppState>,
    Extension(gate): Extension<Gate>,
    Path(params): Params,
    request: Request,
) -> Response {
    let outcome = gate.card(&state, params.clone(), request).await;
    match outcome {
        Ok(Outcome::Node(parts, body)) => {
            let request = Request::from_parts(parts, Body::from(body));
            relay::turn(
                &state,
                &gate.shared,
                gate.upstream.clone(),
                &gate.headers,
                &params,
                request,
            )
            .await
        }
        outcome => gate.close(outcome).await,
    }
}

pub(super) async fn stop(
    State(state): State<AppState>,
    Extension(gate): Extension<Gate>,
    Path(params): Params,
    request: Request,
) -> Response {
    let outcome = gate.stop(&state, params, request).await;
    gate.close(outcome).await
}
