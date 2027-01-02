//! The person's answer to the pending card (`construir/card-answer.ts` and `card-confirm.ts`): the only
//! thing that creates a document, a feedback or a preference from a conversation, with their permissions.
//! An answer is checked against the card the server kept, never against what the client says it showed.

use std::sync::LazyLock;

use axum::{extract::FromRequestParts, http::request::Parts};
use regex::Regex;
use serde_json::{json, Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{design, draft_rules, requirements, tools::scan};
use crate::{
    auth::ProjectAccess,
    design::NewDesign,
    error::ApiError,
    jobs::{JobsError, Limit, Queue},
    livedoc::{Doc, Origin},
    permissions::Action,
    quotas::Limits,
    state::AppState,
    store::audit,
    writes,
};

const MAX_ID: usize = 100;
/// `AGENT_USER_MESSAGE_MAX_LENGTH`.
const MAX_TEXT: usize = 8 * 1024;
const MAX_ANSWERS: usize = 5;
const MAX_OPTIONS: usize = 6;
const MAX_PREFERENCE: usize = 500;
const MAX_PREFERENCES: i64 = 50;
const NOT_PENDING: &str = "that card is no longer pending";

pub(super) fn not_pending() -> ApiError {
    ApiError::conflict(NOT_PENDING)
}

/// `MAX_QUEUED_DESIGN_JOBS`.
pub(super) const MAX_QUEUED_JOBS: i64 = 5;

pub(super) struct Given {
    pub(super) card_id: String,
    body: Map<String, Value>,
}

fn sized(value: &Value, max: usize) -> Option<&str> {
    value
        .as_str()
        .filter(|text| (1..=max).contains(&text.encode_utf16().count()))
}

fn answered(entry: &Value) -> bool {
    let Some(entry) = entry.as_object() else {
        return false;
    };
    let known = |key: &str| matches!(key, "questionId" | "optionIds" | "text" | "useRecommended");
    let options = entry.get("optionIds").is_none_or(|ids| {
        ids.as_array().is_some_and(|ids| {
            (1..=MAX_OPTIONS).contains(&ids.len())
                && ids.iter().all(|id| sized(id, MAX_ID).is_some())
        })
    });
    let text = entry
        .get("text")
        .is_none_or(|text| sized(text, MAX_TEXT).is_some());
    let recommended = entry.get("useRecommended");
    let written = entry.contains_key("optionIds") || entry.contains_key("text");
    entry.keys().all(|key| known(key))
        && entry
            .get("questionId")
            .and_then(|id| sized(id, MAX_ID))
            .is_some()
        && options
        && text
        && match recommended {
            Some(taken) => *taken == true && !written,
            None => written,
        }
}

/// One line, all of it visible to whoever approves it.
fn preference(text: &str) -> Option<String> {
    static UNSEEN: LazyLock<Option<Regex>> =
        LazyLock::new(|| Regex::new(r"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]").ok());
    let text = text.trim();
    let visible = UNSEEN.as_ref().is_some_and(|unseen| !unseen.is_match(text));
    (visible && (1..=MAX_PREFERENCE).contains(&text.encode_utf16().count()))
        .then(|| text.to_owned())
}

/// The shape of `construirCardAnswerSchema`. What only the cards of Node read is left for Node to judge.
pub(super) fn given(body: &Value) -> Option<Given> {
    let mut body = body.as_object()?.clone();
    let card_id = sized(body.get("cardId")?, MAX_ID)?.to_owned();
    let allowed: &[&str] = match body.get("kind")?.as_str()? {
        "questions" => {
            let answers = body.get("answers")?.as_array()?;
            let mut ids: Vec<&str> = answers
                .iter()
                .filter_map(|a| a["questionId"].as_str())
                .collect();
            ids.sort_unstable();
            ids.dedup();
            let each = (1..=MAX_ANSWERS).contains(&answers.len()) && answers.iter().all(answered);
            if !each || ids.len() != answers.len() {
                return None;
            }
            &["cardId", "kind", "answers"]
        }
        "confirm" => {
            body.get("confirmed")?.as_bool()?;
            if let Some(text) = body.get("text") {
                let text = preference(text.as_str()?)?;
                body.insert("text".into(), text.into());
            }
            &[
                "cardId",
                "kind",
                "confirmed",
                "name",
                "files",
                "archive",
                "text",
                "variant",
                "reason",
                "when",
                "otherSection",
                "paths",
            ]
        }
        _ => return None,
    };
    body.keys()
        .all(|key| allowed.contains(&key.as_str()))
        .then_some(Given { card_id, body })
}

/// What an answer asks for, checked before the card is claimed.
pub(super) enum Answer {
    Said {
        message: String,
        answered_card: Value,
    },
    Declined,
    Feedback,
    Draft,
    SavePreference(String),
    ForgetPreference,
    Design,
    /// A card of designs, design systems, export, import or delivery, with what came with the click.
    Designs(Map<String, Value>),
}

fn escaped(text: &str) -> String {
    text.replace('<', "\\u003c").replace('>', "\\u003e")
}

/// No question but the card's. One left unanswered stays open, as the card says it will.
fn describe(card: &Value, answers: &[Value]) -> Result<Answer, ApiError> {
    let invalid = |message: String| ApiError::validation(message);
    let questions = card["questions"].as_array().cloned().unwrap_or_default();
    if answers
        .iter()
        .any(|a| questions.iter().all(|q| q["id"] != a["questionId"]))
    {
        return Err(invalid("the card has no such question".into()));
    }
    let mut lines = vec!["Mis respuestas:".to_owned()];
    let mut described = Vec::new();
    for (position, question) in questions.iter().enumerate() {
        let number = position + 1;
        let id = question["id"].as_str().unwrap_or_default();
        let Some(entry) = answers.iter().find(|a| a["questionId"] == question["id"]) else {
            lines.push(format!("- Pregunta {number}: sin respuesta, queda abierta"));
            described.push(json!({ "prompt": question["prompt"], "chosen": [], "open": true }));
            continue;
        };
        let recommended = entry["useRecommended"] == true;
        let wanted: Vec<Value> = if recommended {
            match question
                .get("recommendedOptionId")
                .filter(|id| !id.is_null())
            {
                Some(option) => vec![option.clone()],
                None => return Err(invalid(format!("{id} has no recommended option"))),
            }
        } else {
            entry["optionIds"].as_array().cloned().unwrap_or_default()
        };
        if wanted.len() > 1 && question["multiple"] != true {
            return Err(invalid(format!("{id} takes one option")));
        }
        let options = question["options"].as_array().cloned().unwrap_or_default();
        let mut said = Vec::new();
        let mut chosen = Vec::new();
        for option in wanted {
            let Some(index) = options.iter().position(|o| o["id"] == option) else {
                let option = option.as_str().unwrap_or_default();
                return Err(invalid(format!("{id} has no option {option}")));
            };
            let suffix = if recommended { " (la recomendada)" } else { "" };
            said.push(format!("opción {}{suffix}", index + 1));
            chosen.push(options[index]["label"].clone());
        }
        let mut answer = json!({ "prompt": question["prompt"], "chosen": chosen });
        if let Some(text) = entry["text"].as_str() {
            said.push(escaped(text));
            answer["text"] = text.into();
        }
        lines.push(format!("- Pregunta {number}: {}", said.join(", ")));
        described.push(answer);
    }
    let mut answered_card = card.clone();
    answered_card["answers"] = described.into();
    Ok(Answer::Said {
        message: lines.join("\n"),
        answered_card,
    })
}

/// `resolveAnswer`: what can be refused is refused while the card is still pending.
pub(super) async fn resolve(
    state: &AppState,
    access: &ProjectAccess,
    card: &Value,
    given: &Given,
    has_document: bool,
) -> Result<Answer, ApiError> {
    let kind = given.body.get("kind").and_then(Value::as_str);
    if card["kind"] == "questions" && kind == Some("questions") {
        let answers = given.body.get("answers").and_then(Value::as_array);
        return describe(card, answers.map_or(&[][..], Vec::as_slice));
    }
    if card["kind"] != "confirm" || kind != Some("confirm") {
        return Err(ApiError::validation("the answer does not match the card"));
    }
    let action = card["action"].as_str().unwrap_or_default();
    if design::cards::handles(action) {
        design::cards::check(state, access, card, &given.body).await?;
        return Ok(Answer::Designs(given.body.clone()));
    }
    if given.body.get("confirmed") != Some(&Value::Bool(true)) {
        return Ok(Answer::Declined);
    }
    match card["action"].as_str() {
        Some("create_feedback") => {
            access.require(Action::SubmitFeedback)?;
            Ok(Answer::Feedback)
        }
        Some("save_preference") => {
            let text = given.body.get("text").unwrap_or(&card["text"]);
            Ok(Answer::SavePreference(
                text.as_str().unwrap_or_default().to_owned(),
            ))
        }
        Some("forget_preference") => Ok(Answer::ForgetPreference),
        Some("generate_design") => Ok(Answer::Design),
        Some("create_draft") => {
            let docs = scan(state, access)
                .await
                .map_err(|error| ApiError::internal(error.message))?;
            draft_rules::allowed(&docs, card, has_document)
                .map_err(|(_, message)| ApiError::conflict(message))?;
            Ok(Answer::Draft)
        }
        _ => Err(not_pending()),
    }
}

/// What the server says to an answer that only queues generation jobs: nothing is left for the model to
/// add, so it is not asked. `None` for any other answer.
pub(super) fn queued_reply(card: &Value, answer: &Answer) -> Option<&'static str> {
    match answer {
        Answer::Design => {
            Some("Quedó en cola. Se genera aparte y tarda un rato: el avance se ve en el lienzo.")
        }
        Answer::Designs(click) if click.get("confirmed") == Some(&Value::Bool(true)) => {
            match card["action"].as_str() {
                Some("send_comments") => {
                    Some("Los comentarios quedaron en cola. Se resuelven aparte y tarda un rato.")
                }
                Some("generate_variants") => Some(
                    "Las variantes quedaron en cola. Cuando terminen, elegí una en la tarjeta.",
                ),
                _ => None,
            }
        }
        _ => None,
    }
}

/// What the answered card leaves behind.
#[derive(Default)]
pub(super) struct Made {
    pub(super) user_message: String,
    pub(super) opening: Vec<Value>,
    /// What the card said, when the answer adds a reading of it.
    pub(super) answered_card: Option<Value>,
    /// A question for the server to research before the turn.
    pub(super) research: Option<String>,
    /// The next card of the same errand, which the turn only has to talk about.
    pub(super) card: Option<Value>,
    /// What the server says instead of [`queued_reply`], when it depends on what was made.
    pub(super) reply: Option<String>,
}

pub(super) enum Failed {
    /// Only this gives the card back.
    NothingMade(ApiError),
    Made(ApiError),
}

pub(super) struct Applying<'a> {
    pub(super) state: &'a AppState,
    pub(super) access: &'a ProjectAccess,
    pub(super) parts: Parts,
    pub(super) conversation: Uuid,
    pub(super) project: Uuid,
    pub(super) slug: &'a str,
    /// What the design quota of the day is judged against.
    pub(super) limits: Limits,
}

impl Applying<'_> {
    /// For what follows a creation that already happened: it is logged, never fatal.
    pub(super) async fn audit(&mut self, action: &str, target: &str, metadata: Value) {
        let recorded = async {
            let origin = Origin::from_request_parts(&mut self.parts, self.state).await?;
            let mut tx = self.state.tenant(&self.access.org_id).await?;
            record(&mut tx, self, origin, action, target, metadata).await?;
            tx.commit().await?;
            Ok::<_, ApiError>(())
        };
        if recorded.await.is_err() {
            tracing::warn!("a step after confirming a card failed");
        }
    }

    async fn draft(&mut self, card: &Value) -> Result<Made, Failed> {
        let kind = card["documentKind"].as_str().unwrap_or_default();
        let title = card["title"].as_str().unwrap_or_default();
        let (fields, appendix) = draft_rules::content(card);
        let created = async {
            let mut tx = self.state.tenant(&self.access.org_id).await?;
            let doc_id = writes::create_construir_draft(
                &mut tx,
                self.project,
                &self.access.user_id,
                kind,
                title,
                fields,
                appendix.as_deref(),
            )
            .await?;
            tx.commit().await?;
            Ok::<_, ApiError>(doc_id)
        };
        let doc_id = created.await.map_err(Failed::NothingMade)?;
        self.audit(
            "document.created",
            &doc_id,
            json!({ "kind": kind, "via": "construir" }),
        )
        .await;
        let doc = Doc::find(self.state.clone(), self.access.clone(), &doc_id)
            .await
            .map_err(Failed::Made)?;
        self.attach(&doc).await.map_err(Failed::Made)?;
        // Tells the client which document the conversation now has, and what it still needs.
        let opening = requirements::check(&doc)
            .await
            .map_or_default(|found| vec![json!({ "type": "requirements", "requirements": found })]);
        let mut parents: Vec<&str> = ["initiativeId", "prdId"]
            .iter()
            .filter_map(|key| card[*key].as_str())
            .collect();
        parents.extend(
            card["architects"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        );
        let from = if parents.is_empty() {
            String::new()
        } else {
            format!(", que cuelga de {}", parents.join(" y "))
        };
        Ok(Made {
            user_message: format!("Confirmé: se creó el borrador {doc_id} ({kind})."),
            opening,
            research: Some(format!("¿Qué hay en este proyecto que sustente, acote o contradiga el {kind} «{title}»{from}?")),
            answered_card: None,
            card: None,
            reply: None,
        })
    }

    async fn attach(&self, doc: &Doc) -> Result<(), ApiError> {
        let mut tx = self.state.tenant(&self.access.org_id).await?;
        let attached = sqlx::query(
            "UPDATE agent_conversations SET document_id = $2, updated_at = now(), document_attached_seq = \
             (SELECT coalesce(max(seq), 0) FROM agent_messages WHERE conversation_id = $1) \
             WHERE id = $1 AND document_id IS NULL",
        )
        .bind(self.conversation)
        .bind(doc.row.id)
        .execute(&mut *tx)
        .await?;
        if attached.rows_affected() == 0 {
            return Err(ApiError::conflict(format!(
                "{} was created but could not be attached to this conversation",
                doc.row.doc_id
            )));
        }
        // What was designed before there was a draft illustrates it too.
        sqlx::query(
            "UPDATE design_projects SET document_id = $3, updated_at = now() \
             WHERE project_id = $1 AND conversation_id = $2 AND document_id IS NULL",
        )
        .bind(self.project)
        .bind(self.conversation)
        .bind(doc.row.id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    async fn feedback(&mut self, card: &Value) -> Result<Made, Failed> {
        let submitted = writes::submit_construir_feedback(
            self.state.clone(),
            self.access.clone(),
            self.parts.clone(),
            card["body"].as_str().unwrap_or_default(),
            card["title"].as_str(),
        )
        .await
        .map_err(Failed::NothingMade)?;
        let id = submitted["id"].as_str().unwrap_or_default();
        Ok(Made {
            user_message: format!("Confirmé: quedó registrado {id}."),
            ..Made::default()
        })
    }

    /// Queues the first job of a new design, within the day's and the queue's limits.
    async fn design(&mut self, card: &Value) -> Result<Made, Failed> {
        let (pool, org) = (self.state.pool(), &self.access.org_id);
        let found: Result<Option<Uuid>, ApiError> = async {
            let mut tx = self.state.tenant(org).await?;
            Ok(
                sqlx::query_scalar("SELECT document_id FROM agent_conversations WHERE id = $1")
                    .bind(self.conversation)
                    .fetch_one(&mut *tx)
                    .await?,
            )
        }
        .await;
        let document = found.map_err(Failed::NothingMade)?;
        if let Some(existing) = card["designId"].as_str() {
            return design::cards::change_design(self, card, existing).await;
        }
        if card["alsoDesigns"].is_array() {
            return design::cards::several_designs(self, card, document).await;
        }
        let kind = card["designKind"].as_str().unwrap_or_default();
        let design = NewDesign {
            conversation: Some(self.conversation),
            document,
            section_anchor: document.and(card["sectionAnchor"].as_str()),
            ..NewDesign::new(
                self.project,
                card["title"].as_str().unwrap_or_default(),
                kind,
                &self.access.user_id,
            )
        };
        let limit = Limit {
            since: chrono::Utc::now()
                .date_naive()
                .and_time(chrono::NaiveTime::MIN)
                .and_utc(),
            max: self.state.settings().design_env.jobs_per_day(),
            max_queued: Some(MAX_QUEUED_JOBS),
            one_active_per_design: true,
            request_format: None,
            except_format: None,
        };
        let request = json!({ "brief": card["brief"] });
        let made = Queue::new(pool.clone(), org)
            .create_with_new_design(&design, &request, &self.access.user_id, &limit)
            .await;
        let limited = |message| Failed::NothingMade(ApiError::rate_limited_because(message));
        let job = match made {
            Ok(Some(job)) => job,
            Ok(None) => {
                return Err(limited("this organization has used its daily design jobs"))
            }
            Err(JobsError::QueueFull | JobsError::DesignBusy) => {
                return Err(limited("this organization already has as many design jobs waiting as it may; wait for one to start or cancel one"))
            }
            Err(JobsError::Database(error)) => return Err(Failed::NothingMade(error.into())),
        };
        let id = job.design_id.to_string();
        self.audit(
            "design.requested",
            &id,
            json!({ "kind": kind, "via": "construir" }),
        )
        .await;
        Ok(Made {
            user_message: format!("Confirmé: se encoló el diseño {id}."),
            ..Made::default()
        })
    }

    async fn save_preference(&mut self, card: &Value, text: String) -> Result<Made, Failed> {
        let saved = async {
            let mut tx = self.state.tenant(&self.access.org_id).await?;
            // One save at a time per project, so two cannot both take the last place.
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
                .bind(format!("prdm:preferences:{}", self.project))
                .execute(&mut *tx)
                .await?;
            let held: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM project_preferences WHERE org_id = $1 AND project_id = $2",
            )
            .bind(&self.access.org_id)
            .bind(self.project)
            .fetch_one(&mut *tx)
            .await?;
            if held >= MAX_PREFERENCES {
                return Err(ApiError::conflict(
                    "El proyecto ya guarda el máximo de preferencias: borrá alguna primero.",
                ));
            }
            let id: String = sqlx::query_scalar(
                "INSERT INTO project_preferences (org_id, project_id, text, created_by) \
                 VALUES ($1, $2, $3, $4) RETURNING id::text",
            )
            .bind(&self.access.org_id)
            .bind(self.project)
            .bind(&text)
            .bind(&self.access.user_id)
            .fetch_one(&mut *tx)
            .await?;
            tx.commit().await?;
            Ok(id)
        };
        let id = saved.await.map_err(Failed::NothingMade)?;
        self.audit("preference.saved", &id, json!({ "via": "construir" }))
            .await;
        // The model is told what was saved, not what it had proposed.
        let mut answered = card.clone();
        answered["text"] = text.into();
        Ok(Made {
            user_message: "Confirmé: se guardó la preferencia.".into(),
            answered_card: Some(answered),
            ..Made::default()
        })
    }

    async fn forget_preference(&mut self, card: &Value) -> Result<Made, Failed> {
        let id = card["preferenceId"].as_str().unwrap_or_default();
        let removed = async {
            let mut tx = self.state.tenant(&self.access.org_id).await?;
            let done = sqlx::query(
                "DELETE FROM project_preferences WHERE org_id = $1 AND project_id = $2 AND id::text = lower($3)",
            )
            .bind(&self.access.org_id)
            .bind(self.project)
            .bind(id)
            .execute(&mut *tx)
            .await?;
            if done.rows_affected() == 0 {
                return Err(ApiError::conflict("that preference is no longer saved"));
            }
            tx.commit().await?;
            Ok(())
        };
        removed.await.map_err(Failed::NothingMade)?;
        self.audit("preference.deleted", id, json!({ "via": "construir" }))
            .await;
        Ok(Made {
            user_message: "Confirmé: se borró la preferencia.".into(),
            ..Made::default()
        })
    }
}

async fn record(
    conn: &mut PgConnection,
    applying: &Applying<'_>,
    origin: Origin,
    action: &str,
    target: &str,
    metadata: Value,
) -> Result<(), ApiError> {
    audit::record(
        conn,
        &audit::Entry {
            project_id: Some(applying.project),
            actor_type: "user".to_owned(),
            actor_id: applying.access.user_id.clone(),
            action: action.to_owned(),
            target: target.to_owned(),
            metadata: metadata.as_object().cloned().unwrap_or_default(),
            ip: origin.ip,
            user_agent: origin.user_agent,
        },
    )
    .await
    .map_err(ApiError::internal)
}

/// Who is answering and how.
pub(super) struct Answering<'a> {
    pub(super) state: &'a AppState,
    pub(super) access: &'a ProjectAccess,
    pub(super) conversation: Uuid,
    /// The organization of the path.
    pub(super) slug: &'a str,
    /// What the design quota of the day is judged against.
    pub(super) limits: Limits,
}

/// Does what a claimed card asked for.
pub(super) async fn apply(
    by: Answering<'_>,
    parts: Parts,
    card: &Value,
    answer: Answer,
) -> Result<Made, Failed> {
    let Answering {
        state,
        access,
        conversation,
        slug,
        limits,
    } = by;
    let project = access
        .project_id
        .parse()
        .map_err(|error| Failed::NothingMade(ApiError::internal(error)))?;
    let mut applying = Applying {
        state,
        access,
        parts,
        conversation,
        project,
        slug,
        limits,
    };
    match answer {
        Answer::Said {
            message,
            answered_card,
        } => Ok(Made {
            user_message: message,
            answered_card: Some(answered_card),
            ..Made::default()
        }),
        Answer::Declined => Ok(Made {
            user_message: "No, no lo crees.".into(),
            ..Made::default()
        }),
        Answer::Feedback => applying.feedback(card).await,
        Answer::Draft => applying.draft(card).await,
        Answer::SavePreference(text) => applying.save_preference(card, text).await,
        Answer::ForgetPreference => applying.forget_preference(card).await,
        Answer::Design => applying.design(card).await,
        Answer::Designs(click) => design::cards::apply(&mut applying, card, &click).await,
    }
}
