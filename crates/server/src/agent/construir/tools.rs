//! The tools of a turn of Construir (`construir/turn.ts`), bound to the person and their conversation.
//! The model creates nothing: what would is a card that waits for the person's click. Only `edit_draft`
//! writes, into the conversation's own draft, and what it writes can be undone.

use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use prdm_agent::{ToolError, ToolSpec, Tools, DEFAULT_MAX_OUTPUT_BYTES};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{compose::SHARED, design, draft_rules, requirements};
use crate::{
    agent::{schema, store, tools::DocTools},
    auth::ProjectAccess,
    construir::{
        cards::CARD,
        conversations::{document_edit, EditRow},
    },
    derived,
    livedoc::{versions, Doc},
    permissions::{can, Action},
    rules::frontmatter_document::ParsedDoc,
    state::AppState,
};

/// What the tools queued for the stream.
#[derive(Clone, Default)]
pub(super) struct Events(Arc<Mutex<Vec<Value>>>);

impl Events {
    pub(super) fn push(&self, event: Value) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(event);
    }

    pub(super) fn drain(&self) -> Vec<Value> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
}

/// Who a turn acts for and on what.
#[derive(Clone)]
pub(super) struct Scope {
    pub(super) state: AppState,
    pub(super) access: ProjectAccess,
    pub(super) slug: String,
    pub(super) conversation: Uuid,
    /// The document of the conversation when the turn began, known once it is prepared.
    pub(super) doc_id: Arc<OnceLock<String>>,
    /// The designs the turn is about, known once it is prepared.
    pub(super) design: Arc<design::DesignTurn>,
    /// The organization of the path.
    pub(super) org_slug: String,
}

impl Scope {
    pub(super) fn org_slug(&self) -> String {
        self.org_slug.clone()
    }
}

const ATTACHMENT_PAGE_CHARS: usize = 8_000;
const MAX_EVIDENCE: usize = 10;
const EXCERPT_UNITS: usize = 300;

/// Anything unexpected: the model learns nothing of it.
#[track_caller]
pub(super) fn failed<E>(_: E) -> ToolError {
    let place = std::panic::Location::caller();
    tracing::error!(%place, "an agent tool failed");
    ToolError::new("tool_error", "the tool failed unexpectedly")
}

fn refused(code: &str, message: impl Into<String>) -> ToolError {
    ToolError::new(code, message)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

pub(super) async fn scan(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<Vec<ParsedDoc>, ToolError> {
    let project = derived::project(state, &access.org_id, &access.project_id)
        .await
        .map_err(failed)?;
    let _permit = derived::permit().await.map_err(failed)?;
    let scan = derived::scan(state, &project).await.map_err(failed)?;
    Ok(scan.docs)
}

/// The first `units` UTF-16 units, on a character.
pub(super) fn cut(text: &str, units: usize) -> &str {
    let mut taken = 0;
    let end = text.char_indices().find(|(_, c)| {
        taken += c.len_utf16();
        taken > units
    });
    end.map_or(text, |(at, _)| &text[..at])
}

fn kind_of(doc: &ParsedDoc) -> &str {
    doc.frontmatter
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn action_of(name: &str) -> Action {
    match name {
        "set_plan" | "ask_user" => Action::UseAgent,
        "propose_design"
        | "propose_draft"
        | "propose_preference"
        | "propose_forget_preference"
        | "edit_draft"
        | "set_design_tokens"
        | "edit_design_source"
        | "edit_design_element"
        | "edit_slides"
        | "propose_variants"
        | "propose_variant_choice"
        | "propose_own_content"
        | "propose_duplicate"
        | "propose_import"
        | "propose_design_system"
        | "edit_design_system" => Action::EditDocument,
        "propose_feedback" => Action::SubmitFeedback,
        _ => Action::View,
    }
}

fn spec(definition: &prdm_agent::ToolDefinition) -> ToolSpec {
    let name = definition.name.as_str();
    ToolSpec {
        definition: definition.clone(),
        writes: matches!(
            name,
            "edit_draft"
                | "set_design_tokens"
                | "edit_design_source"
                | "edit_design_element"
                | "edit_slides"
        ),
        terminal: matches!(name, "ask_user" | "record_evidence" | "edit_design_system")
            || name.starts_with("propose_"),
        max_output_bytes: match name {
            // A page at its worst, every character escaped.
            "read_attachment" | "read_design_file" => 100 * 1024,
            "read_design_element" => 64 * 1024,
            _ => DEFAULT_MAX_OUTPUT_BYTES,
        },
    }
}

/// With what the schema gives an absent argument, which its JSON Schema also lists as required.
fn with_defaults(schema: &Value, mut arguments: Value) -> Value {
    let Some(given) = arguments.as_object_mut() else {
        return arguments;
    };
    for (name, property) in schema["properties"].as_object().into_iter().flatten() {
        if let Some(default) = property.get("default") {
            given.entry(name).or_insert_with(|| default.clone());
        }
    }
    arguments
}

/// Without the optional arguments a model filled with nothing (`withoutBlankOptionals`).
fn without_blanks(schema: &Value, arguments: Value) -> Value {
    let Value::Object(arguments) = arguments else {
        return arguments;
    };
    let required = schema["required"].as_array();
    let blank = |value: &Value| match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        Value::Array(items) => items.is_empty(),
        Value::Object(object) => object.is_empty(),
        _ => false,
    };
    arguments
        .into_iter()
        .filter(|(key, value)| {
            let optional = schema["properties"].get(key).is_some()
                && !required.is_some_and(|all| all.iter().any(|one| one == key));
            !(optional && blank(value))
        })
        .collect::<Map<_, _>>()
        .into()
}

pub(super) struct ConstruirTools {
    pub(super) scope: Scope,
    pub(super) events: Events,
    specs: Vec<ToolSpec>,
}

impl ConstruirTools {
    /// `only` keeps those of these names, in the order given.
    pub(super) fn new(scope: Scope, events: Events, only: Option<&[&str]>) -> Self {
        let named = |name: &&str| SHARED.tools.iter().find(|tool| tool.name == *name);
        let specs = match only {
            Some(only) => only.iter().filter_map(named).map(spec).collect(),
            None => SHARED
                .tools
                .iter()
                .map(spec)
                .chain(design::specs(spec))
                .collect(),
        };
        Self {
            scope,
            events,
            specs,
        }
    }

    /// With one more tool, which is the caller's to run.
    pub(super) fn offering(mut self, definition: &prdm_agent::ToolDefinition) -> Self {
        self.specs.push(spec(definition));
        self
    }

    async fn document(&self) -> Result<Option<Doc>, ToolError> {
        let Some(doc_id) = self.scope.doc_id.get() else {
            return Ok(None);
        };
        Doc::find(self.scope.state.clone(), self.scope.access.clone(), doc_id)
            .await
            .map(Some)
            .map_err(failed)
    }

    async fn required_document(&self) -> Result<Doc, ToolError> {
        self.document()
            .await?
            .ok_or_else(|| refused("no_document", "this conversation has no document yet"))
    }

    /// The permission of the call, on who the person is now.
    async fn allow(&self, spec: &ToolSpec) -> Result<(), ToolError> {
        let access = &self.scope.access;
        let role = store::role(
            self.scope.state.pool(),
            &access.org_id,
            &access.project_id,
            &access.user_id,
        )
        .await
        .map_err(failed)?
        .ok_or_else(|| failed("no longer a member"))?;
        if !can(role, action_of(&spec.definition.name)) {
            return Err(refused(
                "forbidden",
                "you do not have permission to use this tool on this project",
            ));
        }
        if spec.writes {
            if let Some(doc) = self.document().await? {
                if doc.row.origin == "generated" || doc.row.workflow_state == "archived" {
                    return Err(refused(
                        "document_read_only",
                        "this document is archived or generated and cannot be written",
                    ));
                }
            }
        }
        Ok(())
    }

    /// Leaves `card` as the pending one, as the schema of a card reads it.
    pub(super) async fn open_card(&self, card: Value) -> Result<(), ToolError> {
        let access = &self.scope.access;
        let mut tx = self
            .scope
            .state
            .tenant(&access.org_id)
            .await
            .map_err(failed)?;
        sqlx::query("UPDATE agent_conversations SET card = $2 WHERE id = $1")
            .bind(self.scope.conversation)
            .bind(&card)
            .execute(&mut *tx)
            .await
            .map_err(failed)?;
        tx.commit().await.map_err(failed)?;
        self.events.push(json!({ "type": "card", "card": card }));
        Ok(())
    }

    /// A confirmation card of `action` with `fields`; `invalid` when the card does not hold.
    pub(super) async fn confirm(&self, action: &str, fields: Value) -> Result<(), ToolError> {
        let mut card = Map::from_iter([
            ("id".to_owned(), json!(Uuid::new_v4().to_string())),
            ("kind".to_owned(), json!("confirm")),
            ("action".to_owned(), json!(action)),
        ]);
        if let Value::Object(fields) = fields {
            card.extend(fields);
        }
        let card = CARD(&Value::Object(card)).ok_or_else(|| {
            refused(
                "invalid_arguments",
                "tool arguments did not match the expected schema. Fix them and call the tool again",
            )
        })?;
        self.open_card(card).await
    }

    async fn set_plan(&self, plan: &Value) -> Result<Value, ToolError> {
        let tasks = plan["tasks"].as_array().map_or(0, Vec::len);
        let plan = crate::construir::cards::PLAN(plan)
            .ok_or_else(|| refused("invalid_arguments", "tool arguments did not match the expected schema — tasks: task ids must be unique. Fix them and call the tool again"))?;
        let access = &self.scope.access;
        let mut tx = self
            .scope
            .state
            .tenant(&access.org_id)
            .await
            .map_err(failed)?;
        sqlx::query("UPDATE agent_conversations SET plan = $2 WHERE id = $1")
            .bind(self.scope.conversation)
            .bind(&plan)
            .execute(&mut *tx)
            .await
            .map_err(failed)?;
        tx.commit().await.map_err(failed)?;
        self.events.push(json!({ "type": "plan", "plan": plan }));
        Ok(json!({ "tasks": tasks }))
    }

    async fn ask_user(&self, input: &Value) -> Result<Value, ToolError> {
        let card = json!({ "id": Uuid::new_v4().to_string(), "kind": "questions", "questions": input["questions"] });
        let card = CARD(&card).ok_or_else(|| {
            refused(
                "invalid_card",
                "question ids, option ids and prompts must be unique",
            )
        })?;
        let asked = card["questions"].as_array().map_or(0, Vec::len);
        self.open_card(card).await?;
        Ok(json!({ "asked": asked, "status": "waiting for the person to answer" }))
    }

    async fn propose_draft(&self, input: &Value) -> Result<Value, ToolError> {
        let kind = text(input, "documentKind").to_owned();
        let docs = scan(&self.scope.state, &self.scope.access).await?;
        draft_rules::allowed(&docs, input, self.scope.doc_id.get().is_some())
            .map_err(|(code, message)| refused(code, message))?;
        self.confirm("create_draft", input.clone()).await?;
        Ok(json!({ "proposed": kind, "status": "waiting for the person to confirm" }))
    }

    /// Only a new design: a conversation that already has one is answered by Node.
    async fn propose_design(&self, input: &Value) -> Result<Value, ToolError> {
        let mut card = input.clone();
        if !input["designId"].is_null() {
            if !input["alsoDesigns"].is_null() {
                return Err(refused(
                    "invalid_arguments",
                    "alsoDesigns only goes with new designs: change one design per card",
                ));
            }
            // A change is confirmed against the real name of the design.
            let design = self.listed_one(&input["designId"]).await.map_err(|_| {
                refused(
                    "unknown_design",
                    "this conversation has no design with that id; omit designId to make a new one",
                )
            })?;
            card["title"] = design.title.into();
        }
        self.confirm("generate_design", card).await?;
        Ok(
            json!({ "proposed": input["designKind"], "status": "waiting for the person to confirm" }),
        )
    }

    async fn saved_preference(&self, id: &str) -> Result<Option<String>, ToolError> {
        let access = &self.scope.access;
        let mut tx = self
            .scope
            .state
            .tenant(&access.org_id)
            .await
            .map_err(failed)?;
        sqlx::query_scalar(
            "SELECT text FROM project_preferences WHERE org_id = $1 AND project_id = $2::uuid AND id::text = lower($3)",
        )
        .bind(&access.org_id)
        .bind(&access.project_id)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(failed)
    }

    async fn forget_preference(&self, input: &Value) -> Result<Value, ToolError> {
        let id = text(input, "preferenceId");
        let saved = self.saved_preference(id).await?.ok_or_else(|| {
            refused(
                "not_found",
                "this project has no saved preference with that id",
            )
        })?;
        self.confirm(
            "forget_preference",
            json!({ "title": "Borrar preferencia", "preferenceId": id, "text": saved }),
        )
        .await?;
        Ok(
            json!({ "proposed": "forget_preference", "text": saved, "status": "waiting for the person to confirm" }),
        )
    }

    async fn initiatives(&self) -> Result<Value, ToolError> {
        let initiatives: Vec<Value> = scan(&self.scope.state, &self.scope.access)
            .await?
            .iter()
            .filter(|doc| {
                kind_of(doc) == "BC" && matches!(doc.node.status.as_str(), "approved" | "closed")
            })
            .map(|doc| json!({ "id": doc.node.id, "title": doc.node.title, "status": doc.node.status }))
            .collect();
        Ok(json!({ "initiatives": initiatives }))
    }

    async fn evidence(&self, input: &Value) -> Result<Value, ToolError> {
        let query = text(input, "query").to_lowercase();
        let words: Vec<&str> = query
            .split_whitespace()
            .filter(|word| word.encode_utf16().count() > 2)
            .collect();
        let docs = scan(&self.scope.state, &self.scope.access).await?;
        let mut scored: Vec<(usize, &ParsedDoc)> = docs
            .iter()
            .filter(|doc| matches!(kind_of(doc), "FB" | "ART"))
            .map(|doc| {
                let held = format!("{} {} {}", doc.node.id, doc.node.title, doc.node.body);
                let held = held.to_lowercase();
                (
                    words.iter().filter(|word| held.contains(*word)).count(),
                    doc,
                )
            })
            .filter(|(score, _)| words.is_empty() || *score > 0)
            .collect();
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.node.id.cmp(&a.1.node.id)));
        let evidence: Vec<Value> = scored
            .iter()
            .take(MAX_EVIDENCE)
            .map(|(_, doc)| {
                json!({
                    "id": doc.node.id,
                    "title": doc.node.title,
                    "status": doc.node.status,
                    "excerpt": cut(doc.node.body.trim(), EXCERPT_UNITS),
                })
            })
            .collect();
        Ok(json!({ "total": scored.len(), "evidence": evidence }))
    }

    async fn check_requirements(&self) -> Result<Value, ToolError> {
        let doc = self.required_document().await?;
        let requirements = requirements::check(&doc).await.map_err(failed)?;
        self.events
            .push(json!({ "type": "requirements", "requirements": requirements }));
        Ok(requirements)
    }

    async fn attachment(&self, input: &Value) -> Result<Value, ToolError> {
        #[derive(sqlx::FromRow)]
        struct File {
            id: String,
            name: String,
            media_type: String,
            bytes: i32,
            width: Option<i32>,
            height: Option<i32>,
            path: Option<String>,
            extracted_text: Option<String>,
        }
        let access = &self.scope.access;
        let mut tx = self
            .scope
            .state
            .tenant(&access.org_id)
            .await
            .map_err(failed)?;
        let files: Vec<File> = sqlx::query_as(
            "SELECT id::text AS id, name, media_type, bytes, width, height, path, extracted_text \
             FROM attachments WHERE org_id = $1 AND conversation_id = $2 ORDER BY created_at, id",
        )
        .bind(&access.org_id)
        .bind(self.scope.conversation)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        let Some(id) = input["attachmentId"].as_str() else {
            let listed: Vec<Value> = files
                .iter()
                .map(|file| {
                    let mut said = json!({ "id": file.id, "name": file.name, "type": file.media_type, "bytes": file.bytes });
                    if let (Some(width @ 1..), Some(height @ 1..)) = (file.width, file.height) {
                        said["width"] = width.into();
                        said["height"] = height.into();
                    }
                    if let Some(path) = file.path.as_ref().filter(|path| !path.is_empty()) {
                        said["path"] = path.as_str().into();
                    }
                    said["readable"] = file.extracted_text.is_some().into();
                    said
                })
                .collect();
            return Ok(json!({ "attachments": listed }));
        };
        let file = files
            .iter()
            .find(|file| file.id.eq_ignore_ascii_case(id))
            .ok_or_else(|| {
                refused(
                    "attachment_not_found",
                    "there is no such file in this conversation",
                )
            })?;
        let held = file.extracted_text.as_deref().ok_or_else(|| {
            refused(
                "attachment_not_readable",
                "there is no text to read in this file",
            )
        })?;
        let units: Vec<u16> = held.encode_utf16().collect();
        let offset = input["offset"].as_f64().unwrap_or(0.0);
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)] // whole, not negative
        let offset = offset as usize;
        let end = offset.saturating_add(ATTACHMENT_PAGE_CHARS);
        let page = units
            .get(offset.min(units.len())..end.min(units.len()))
            .unwrap_or_default();
        let mut said = json!({
            "name": file.name,
            "offset": offset,
            "length": units.len(),
            "content": String::from_utf16_lossy(page),
        });
        if end < units.len() {
            said["nextOffset"] = end.into();
        }
        Ok(said)
    }

    async fn edit_draft(&self, input: &Value) -> Result<Value, ToolError> {
        let edits = input["edits"].as_array().cloned().unwrap_or_default();
        for (index, edit) in edits.iter().enumerate() {
            if edit["expectedText"].is_null() == edit["section"].is_null() {
                return Err(refused("invalid_arguments", format!("tool arguments did not match the expected schema — edits.{index}: give expectedText or section, one of the two. Fix them and call the tool again")));
            }
        }
        let set = input["fields"]["set"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let unset = input["fields"]["unset"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        if edits.is_empty() && set.is_empty() && unset.is_empty() {
            return Err(refused("invalid_arguments", "tool arguments did not match the expected schema — (root): say what to change: edits or fields. Fix them and call the tool again"));
        }
        let doc = self.required_document().await?;
        let kind = doc.row.kind.as_str();
        if !matches!(kind, "BC" | "PRD" | "MRD" | "FR" | "SDD" | "ADR" | "ART") {
            return Err(refused(
                "unsupported_kind",
                format!("a {kind} cannot be written here"),
            ));
        }
        if doc.row.origin == "generated"
            || !matches!(doc.row.workflow_state.as_str(), "draft" | "in_review")
        {
            return Err(refused(
                "document_read_only",
                "only a draft or a document in review can be edited; this one cannot",
            ));
        }
        let access = &self.scope.access;
        let applied = doc
            .ask(json!({
                "op": "draft",
                "edits": edits,
                "set": set,
                "unset": unset,
                "kind": kind,
                "onBehalfOf": access.user_id,
            }))
            .await
            .map_err(failed)?;
        if let Some(refusal) = applied.get("refused") {
            return Err(refused(text(refusal, "code"), text(refusal, "message")));
        }
        let summary = text(input, "summary");
        // The document is already written: whatever fails from here on is logged, and the call still
        // succeeds, or the model would write it a second time.
        let written = self.record(&doc, summary, &applied).await;
        if written.is_err() {
            tracing::error!("an agent edit was written but not recorded");
        }
        if versions::capture(&doc, "agent_edit", None).await.is_err() {
            tracing::error!("an agent edit was written but not versioned");
        }
        let Ok(Some(edit)) = written else {
            return Ok(
                json!({ "written": [], "summary": summary, "note": "written, but it cannot be undone from here; do not write it again" }),
            );
        };
        let id = edit["id"].clone();
        self.events
            .push(json!({ "type": "document_edit", "edit": edit }));
        Ok(json!({ "written": [id], "summary": summary }))
    }

    /// The rows of one call, written together so that they share their time.
    async fn record(
        &self,
        doc: &Doc,
        summary: &str,
        applied: &Value,
    ) -> Result<Option<Value>, sqlx::Error> {
        let access = &self.scope.access;
        let mut rows: Vec<Value> = applied["texts"].as_array().cloned().unwrap_or_default();
        if !applied["fields"].is_null() {
            rows.push(json!({ "fields": applied["fields"] }));
        }
        let mut tx = crate::store::tenant(self.scope.state.pool(), &access.org_id).await?;
        let mut written = Vec::new();
        for row in &rows {
            let held = |key: &str| row[key].as_str().map(str::to_owned);
            let fields = row.get("fields").filter(|fields| !fields.is_null());
            let stored: EditRow = sqlx::query_as(
                "INSERT INTO agent_document_edits (org_id, conversation_id, document_id, anchor_start, \
                 anchor_end, text_before, text_after, summary, fields, requested_by) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) \
                 RETURNING id::text, document_id::text, $11::text AS doc_id, text_before, text_after, \
                 summary, fields, created_at, undone_at",
            )
            .bind(&access.org_id)
            .bind(self.scope.conversation)
            .bind(doc.row.id)
            .bind(held("anchorStart"))
            .bind(held("anchorEnd"))
            .bind(held("textBefore"))
            .bind(held("textAfter"))
            .bind(summary)
            .bind(fields)
            .bind(&access.user_id)
            .bind(&doc.row.doc_id)
            .fetch_one(&mut *tx)
            .await?;
            written.push(stored);
        }
        tx.commit().await?;
        Ok((!written.is_empty()).then(|| document_edit(written.iter().collect())))
    }

    async fn answer(&self, name: &str, input: &Value) -> Result<Value, ToolError> {
        let proposed =
            |what: &str| json!({ "proposed": what, "status": "waiting for the person to confirm" });
        match name {
            "set_plan" => self.set_plan(input).await,
            "ask_user" => self.ask_user(input).await,
            "propose_draft" => self.propose_draft(input).await,
            "propose_design" => self.propose_design(input).await,
            "propose_feedback" => {
                self.confirm("create_feedback", input.clone()).await?;
                Ok(proposed("FB"))
            }
            "propose_preference" => {
                let card = json!({ "title": "Recordar preferencia", "text": input["text"] });
                self.confirm("save_preference", card).await?;
                Ok(proposed("preference"))
            }
            "propose_forget_preference" => self.forget_preference(input).await,
            "list_approved_initiatives" => self.initiatives().await,
            "search_evidence" => self.evidence(input).await,
            "check_requirements" => self.check_requirements().await,
            "read_attachment" => self.attachment(input).await,
            "open_sketch" => {
                self.events.push(json!({ "type": "design_sketch" }));
                Ok(json!({ "opened": true }))
            }
            "edit_draft" => self.edit_draft(input).await,
            _ => {
                if let Some(answered) = self.design_tool(name, input).await {
                    return answered;
                }
                let scope = &self.scope;
                let reads = DocTools::reader(
                    scope.state.clone(),
                    scope.access.clone(),
                    scope.slug.clone(),
                    scope.doc_id.get().cloned(),
                );
                reads.read(name, input).await
            }
        }
    }
}

impl Tools for ConstruirTools {
    fn specs(&self) -> &[ToolSpec] {
        &self.specs
    }

    async fn run(&self, name: &str, arguments: Value) -> Result<Value, ToolError> {
        let spec = self.specs().iter().find(|s| s.definition.name == name);
        let spec = spec.ok_or_else(|| failed("unknown tool"))?;
        let of_designs = SHARED.design_tools.iter().any(|tool| tool.name == name);
        if self.scope.design.talks_only() || (of_designs && !self.scope.design.applies(name)) {
            return Err(refused(
                "not_available_now",
                "this tool does not work in this turn: it has no design of this conversation, or no screen or element the person selected, for it to work on. With several designs and none marked, call use_design first",
            ));
        }
        let schema = &spec.definition.parameters;
        let arguments = if matches!(
            name,
            "propose_draft"
                | "propose_design"
                | "propose_send_comments"
                | "propose_design_link"
                | "propose_design_approval"
                | "propose_design_system"
                | "propose_export"
                | "propose_import"
        ) {
            without_blanks(schema, arguments)
        } else {
            arguments
        };
        let arguments = with_defaults(schema, arguments);
        // A card of questions is repaired before it is judged, by the schema of the card.
        if name != "ask_user" {
            schema::validate(schema, &arguments)
                .map_err(|message| refused("invalid_arguments", message))?;
        }
        self.allow(spec).await?;
        self.answer(name, &arguments).await
    }
}
