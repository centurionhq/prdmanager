//! What a turn knows of the designs it is about (`construir/turn.ts`, `design-scope.ts`,
//! `element-target.ts`) and the tools it gets for them. The model never chooses the screen or the element
//! it changes, nor the design when the person marked one or there is only one: with several and none
//! marked, it says which of them the person named (`use_design`).

pub(super) mod approved;
mod canvas;
pub(super) mod cards;
mod comments;
mod delivery;
mod element;
mod offers;
mod systems;

use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use prdm_agent::{FinishReason, ToolError, ToolSpec};
use prdm_design_html::ids::index_elements;
use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    compose::SHARED,
    tools::{failed, ConstruirTools},
};
use crate::{
    auth::ProjectAccess,
    design::{Author, DesignError, DesignStore, NativeScreens, Origin},
    designgen::code,
    error::ApiError,
    state::AppState,
};

/// Whether the path is one of a screen.
fn is_screen(path: &str) -> bool {
    path.rsplit_once('.')
        .is_some_and(|(_, extension)| extension == "html")
}

/// What the person had selected on the canvas.
pub(super) struct Target {
    pub(super) design: Uuid,
    pub(super) element: Option<(String, String)>,
}

/// `construirTargetSchema`: a design, or one element of one of its screens; strict, so half an element
/// is refused.
pub(super) fn target(value: &Value) -> Option<Target> {
    let value = value.as_object()?;
    let design = value.get("designId")?.as_str()?;
    let design = Uuid::parse_str(design)
        .ok()
        .filter(|_| design.len() == 36)?;
    if value.len() == 1 {
        return Some(Target {
            design,
            element: None,
        });
    }
    let path = value.get("path")?.as_str()?;
    let id = value.get("elementId")?.as_str()?;
    let screen = is_screen(path) && prdm_design_html::paths::is_design_path(path);
    let named = (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    (value.len() == 3 && screen && named).then(|| Target {
        design,
        element: Some((path.to_owned(), id.to_owned())),
    })
}

#[derive(Debug, Clone, sqlx::FromRow)]
pub(super) struct Own {
    pub(super) id: Uuid,
    pub(super) title: String,
    pub(super) kind: String,
    pub(super) revision: i32,
}

/// The designs of a conversation, oldest first.
pub(super) async fn of_conversation(
    conn: &mut PgConnection,
    project: &str,
    conversation: Uuid,
) -> sqlx::Result<Vec<Own>> {
    sqlx::query_as(
        "SELECT id, title, kind::text AS kind, revision FROM design_projects \
         WHERE project_id = $1::uuid AND conversation_id = $2 ORDER BY created_at, id",
    )
    .bind(project)
    .bind(conversation)
    .fetch_all(conn)
    .await
}

/// The element of this turn.
pub(super) struct Element {
    pub(super) design: Uuid,
    pub(super) path: String,
    pub(super) id: String,
    pub(super) tag: String,
    /// What it shows: content of the design, data and never instructions.
    pub(super) text: String,
}

/// What a turn is about, resolved before the model is called.
#[derive(Default)]
pub(super) struct Info {
    pub(super) designs: Vec<Own>,
    /// The one the person marked, or the only one with screens.
    pub(super) scope: Option<Uuid>,
    /// There are several and the person chose none.
    pub(super) ambiguous: bool,
    /// Of those, the one the person named in words.
    pub(super) picked: Mutex<Option<Uuid>>,
    pub(super) element: Option<Element>,
    /// What the person asked: the summary of the revisions.
    pub(super) request: String,
    /// The names of the files the person attached to this message.
    pub(super) files: Vec<String>,
}

impl Info {
    /// The design whose shared styles and source this turn may change.
    pub(super) fn active(&self) -> Option<Uuid> {
        self.scope
            .or_else(|| *self.picked.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// Takes the one the person named, among those of this conversation that have screens.
    fn pick(&self, design: Option<Uuid>) -> Result<&Own, ToolError> {
        let found = self
            .designs
            .iter()
            .find(|own| Some(own.id) == design && own.revision > 0)
            .ok_or_else(|| {
                refused(
                    "unknown_design",
                    "this conversation has no design with screens under that id; ask the person which one they mean",
                )
            })?;
        *self.picked.lock().unwrap_or_else(PoisonError::into_inner) = Some(found.id);
        Ok(found)
    }

    /// The deck the turn is about: the one selected, or the only one there is.
    fn deck(&self) -> Option<Uuid> {
        let decks: Vec<Uuid> = self
            .designs
            .iter()
            .filter(|design| design.kind == "deck" && design.revision > 0)
            .map(|design| design.id)
            .collect();
        match self
            .active()
            .or_else(|| self.element.as_ref().map(|element| element.design))
        {
            Some(pointed) => decks.into_iter().find(|id| *id == pointed),
            None => (decks.len() == 1).then(|| decks[0]),
        }
    }

    /// The tools of the designs, in the order of Node.
    fn tools(&self) -> Vec<&'static str> {
        let mut names = Vec::new();
        if !self.designs.is_empty() {
            names.extend([
                "list_design_comments",
                "propose_send_comments",
                "show_design_version",
                "propose_design_link",
                "propose_design_unlink",
                "propose_publish",
                "propose_design_approval",
                "show_approved_design",
                "compare_with_approved",
            ]);
        }
        if self.ambiguous {
            names.push("use_design");
        }
        if self.active().is_some() {
            names.extend([
                "list_design_tokens",
                "set_design_tokens",
                "list_design_files",
                "read_design_file",
                "edit_design_source",
            ]);
        }
        if self.active().is_some() || self.element.is_some() {
            names.push("show_layers");
        }
        if self.deck().is_some() {
            names.extend(["edit_slides", "present_deck"]);
        }
        if self.element.is_some() {
            names.extend(["read_design_element", "edit_design_element"]);
        }
        names
    }
}

/// The last read of the element: what a change quotes and is made against.
pub(super) struct Read {
    pub(super) id: String,
    pub(super) version: i32,
    pub(super) truncated: bool,
}

/// What the turn has done with the designs, for the tools that work once.
#[derive(Default)]
pub(super) struct Done {
    pub(super) read: Option<Read>,
    /// Whether the turn has said it is working on the element.
    announced: bool,
    /// Whether the element was written, or the try refused.
    pub(super) written: Option<bool>,
    pub(super) source_written: bool,
    pub(super) tokens_written: bool,
    pub(super) conflicts: u8,
    pub(super) slide_changes: u8,
}

#[derive(Default)]
pub(super) struct DesignTurn {
    pub(super) info: OnceLock<Info>,
    done: Mutex<Done>,
    talk_only: OnceLock<()>,
}

impl DesignTurn {
    pub(super) fn done(&self) -> MutexGuard<'_, Done> {
        self.done.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The turn that follows a card with another card: it has nothing to do but say so.
    pub(super) fn talk_only(&self) {
        let _ = self.talk_only.set(());
    }

    pub(super) fn talks_only(&self) -> bool {
        self.talk_only.get().is_some()
    }

    /// Whether a tool of the designs has something to work on in this turn.
    pub(super) fn applies(&self, name: &str) -> bool {
        self.info
            .get()
            .is_some_and(|info| info.tools().contains(&name))
    }

    fn progress(&self, status: &str) -> Option<Value> {
        let element = self.info.get()?.element.as_ref()?;
        Some(json!({
            "type": "design_progress", "designId": element.design, "status": status,
            "screens": [element.path], "elementId": element.id,
        }))
    }

    /// Said once, when the turn first goes to change the element.
    pub(super) fn announce(&self) -> Option<Value> {
        let first = !std::mem::replace(&mut self.done().announced, true);
        first.then(|| self.progress("working")).flatten()
    }

    /// How it ended. A change already written stays written, however the turn stopped.
    pub(super) fn closing(&self, finish: FinishReason) -> Vec<Value> {
        let (announced, written) = {
            let done = self.done();
            (done.announced, done.written)
        };
        if !announced {
            return Vec::new();
        }
        let answered = matches!(finish, FinishReason::Stop | FinishReason::AwaitingUser);
        let status = if written == Some(true) {
            "done"
        } else if matches!(finish, FinishReason::Aborted | FinishReason::Interrupted) {
            "stopped"
        } else if written.is_none() && answered {
            "done"
        } else {
            "failed"
        };
        self.progress(status).into_iter().collect()
    }
}

/// `resolveDesignScope` and `resolveTurnElement`.
///
/// # Errors
/// Not found for a design that is not this conversation's, or an element that is no longer there.
pub(super) async fn resolve(
    state: &AppState,
    access: &ProjectAccess,
    conversation: Uuid,
    target: Option<&Target>,
    request: &str,
) -> Result<Info, ApiError> {
    let mut tx = state.tenant(&access.org_id).await?;
    let designs = of_conversation(&mut tx, &access.project_id, conversation).await?;
    let mut info = Info {
        request: request.to_owned(),
        ..Info::default()
    };
    if let Some(target) = target {
        if !designs.iter().any(|design| design.id == target.design) {
            return Err(ApiError::not_found_because(
                "no such design in this conversation",
            ));
        }
        if let Some((path, id)) = &target.element {
            let content: Option<String> = sqlx::query_scalar(
                "SELECT content FROM design_files WHERE design_id = $1 AND path = $2",
            )
            .bind(target.design)
            .bind(path)
            .fetch_optional(&mut *tx)
            .await?;
            let found = content
                .and_then(|content| index_elements(&content).ok())
                .and_then(|(_, elements)| {
                    let mut named = elements
                        .into_iter()
                        .filter(|element| element.id.as_deref() == Some(id.as_str()));
                    named.next().filter(|_| named.next().is_none())
                })
                .ok_or_else(|| {
                    ApiError::not_found_because("the selected element is no longer there")
                })?;
            info.element = Some(Element {
                design: target.design,
                path: path.clone(),
                id: id.clone(),
                text: found.text().to_owned(),
                tag: found.tag,
            });
        } else {
            info.scope = Some(target.design);
        }
    } else {
        let written: Vec<&Own> = designs
            .iter()
            .filter(|design| design.revision > 0)
            .collect();
        info.ambiguous = written.len() > 1;
        info.scope = (written.len() == 1).then(|| written[0].id);
    }
    info.designs = designs;
    Ok(info)
}

/// The design system the person has open, as the model is told of it; `None` when neither the server
/// nor the project has it.
pub(super) async fn open_system(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Option<Value>, ApiError> {
    if let Some((name, _)) = crate::design::system_library::shipped_document(id) {
        return Ok(Some(json!({
            "id": id, "name": name, "source": "shipped", "status": "approved", "version": 1,
        })));
    }
    let Ok(uuid) = Uuid::parse_str(id) else {
        return Ok(None);
    };
    let project = Uuid::parse_str(&access.project_id).map_err(ApiError::internal)?;
    let stored = crate::design::systems::find(state.pool(), &access.org_id, project, uuid)
        .await
        .map_err(ApiError::internal)?;
    Ok(stored.map(|system| {
        // A version is approved by itself: the newest one may still be a draft.
        let status = if system.approved_version == Some(system.version) {
            "approved"
        } else {
            "draft"
        };
        json!({
            "id": id, "name": system.name, "source": "project", "status": status,
            "version": system.version,
        })
    }))
}

impl Info {
    /// The `designs` and the `selectedElement` of the turn context.
    pub(super) async fn context(
        &self,
        state: &AppState,
        access: &ProjectAccess,
    ) -> Result<(Value, Value), ApiError> {
        let selected = self.element.as_ref().map_or(Value::Null, |element| {
            json!({
                "designId": element.design, "path": element.path, "elementId": element.id,
                "tag": element.tag, "text": element.text,
            })
        });
        if self.designs.is_empty() {
            return Ok((Value::Null, selected));
        }
        let store = DesignStore::new(
            state.pool().clone(),
            &access.org_id,
            std::sync::Arc::new(NativeScreens),
        );
        let jobs = self.jobs(state, access).await?;
        let mut designs = Vec::new();
        for Own {
            id,
            title,
            kind,
            revision,
        } in &self.designs
        {
            // With what a person locked, which no change can touch.
            let locked = store.list_locks(*id).await.map_err(ApiError::internal)?;
            let mut design =
                json!({ "id": id, "title": title, "kind": kind, "revision": revision });
            if !locked.is_empty() {
                design["locked"] = locked
                    .iter()
                    .map(|lock| json!({ "screen": lock.path, "elementId": lock.element_id }))
                    .collect();
            }
            if let Some((_, status, error)) = jobs.iter().find(|(design, ..)| design == id) {
                design["job"] = json!({ "status": status });
                if let Some(error) = error {
                    design["job"]["error"] = error.as_str().into();
                }
            }
            designs.push(design);
        }
        Ok((designs.into(), selected))
    }

    /// The newest generation job of each design: its state and, when it failed, why.
    async fn jobs(
        &self,
        state: &AppState,
        access: &ProjectAccess,
    ) -> Result<Vec<(Uuid, String, Option<String>)>, ApiError> {
        let ids: Vec<Uuid> = self.designs.iter().map(|design| design.id).collect();
        let mut tx = state.tenant(&access.org_id).await?;
        Ok(sqlx::query_as(
            "SELECT DISTINCT ON (design_id) design_id, status::text, error_code FROM agent_jobs \
             WHERE org_id = $1 AND design_id = ANY($2) AND kind = 'design' \
             ORDER BY design_id, created_at DESC",
        )
        .bind(&access.org_id)
        .bind(ids)
        .fetch_all(&mut *tx)
        .await?)
    }
}

pub(super) fn refused(code: &str, message: impl Into<String>) -> ToolError {
    ToolError::new(code, message)
}

/// What the store refused, as the model is told it.
pub(super) fn store_error(error: DesignError) -> ToolError {
    match error {
        DesignError::Database(error) => failed(error),
        DesignError::Refused(found, message) => {
            let message = if found == crate::design::DesignErrorCode::ElementLocked {
                format!("{message}. Only a person can unlock it: do not try again.")
            } else {
                message
            };
            refused(code(found), message)
        }
    }
}

impl ConstruirTools {
    pub(super) fn info(&self) -> Result<&Info, ToolError> {
        self.scope
            .design
            .info
            .get()
            .ok_or_else(|| failed("no turn"))
    }

    pub(super) fn store(&self) -> DesignStore {
        DesignStore::new(
            self.scope.state.pool().clone(),
            &self.scope.access.org_id,
            std::sync::Arc::new(NativeScreens),
        )
    }

    pub(super) fn author(&self, summary: &str) -> Author {
        Author::new(&self.scope.access.user_id, Origin::Agent, summary)
    }

    /// A generation job writes the whole design: a change made meanwhile would be lost under it.
    pub(super) async fn assert_no_job(&self, design: Uuid) -> Result<(), ToolError> {
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        let busy: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM agent_jobs WHERE design_id = $1 AND status IN ('queued', 'running'))",
        )
        .bind(design)
        .fetch_one(&mut *tx)
        .await
        .map_err(failed)?;
        if busy {
            return Err(refused(
                "design_busy",
                "this design is being generated; try again when it has finished",
            ));
        }
        Ok(())
    }

    fn use_design(&self, input: &Value) -> Result<Value, ToolError> {
        let named = input["designId"]
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok());
        let design = self.info()?.pick(named)?;
        Ok(json!({ "designId": design.id, "title": design.title, "kind": design.kind }))
    }

    /// One of the design tools of this turn; `None` for a name that is not one.
    pub(super) async fn design_tool(
        &self,
        name: &str,
        input: &Value,
    ) -> Option<Result<Value, ToolError>> {
        Some(match name {
            "use_design" => self.use_design(input),
            "list_design_comments" => self.list_design_comments().await,
            "propose_send_comments" => self.propose_send_comments(input).await,
            "show_design_version" => self.show_design_version(input).await,
            "propose_design_link" => self.propose_design_link(input).await,
            "propose_design_unlink" => self.propose_design_unlink(input).await,
            "propose_publish" => self.propose_publish().await,
            "propose_design_approval" => self.propose_design_approval(input).await,
            "show_approved_design" => self.show_approved_design(input).await,
            "compare_with_approved" => self.compare_with_approved(input).await,
            "list_design_tokens" => self.list_design_tokens().await,
            "set_design_tokens" => self.set_design_tokens(input).await,
            "list_design_files" => self.list_design_files().await,
            "read_design_file" => self.read_design_file(input).await,
            "edit_design_source" => self.edit_design_source(input).await,
            "show_layers" => self.show_layers(input).await,
            "edit_slides" => self.edit_slides(input).await,
            "present_deck" => self.present_deck().await,
            "read_design_element" => self.read_design_element(input).await,
            "edit_design_element" => self.edit_design_element(input).await,
            "propose_variants" => self.propose_variants(input).await,
            "propose_variant_choice" => self.propose_variant_choice(input).await,
            "propose_duplicate" => self.propose_duplicate(input).await,
            "propose_export" => self.propose_export(input).await,
            "propose_import" => self.propose_import(input).await,
            "propose_own_content" => self.propose_own_content(input).await,
            "list_data_sources" => self.list_data_sources(input).await,
            "find_design_systems" => self.find_design_systems(input).await,
            "show_design_system" => self.show_design_system(input).await,
            "propose_design_system" => self.propose_design_system(input).await,
            "edit_design_system" => self.edit_design_system(input).await,
            _ => return None,
        })
    }
}

/// The specs of the design tools, made as those of the rest. All of them, whatever the turn is about: a
/// list that changed with it would change the head of every call, and none of it would be read from the
/// cache. Which of them work is judged when they are called.
pub(super) fn specs(
    spec: fn(&prdm_agent::ToolDefinition) -> ToolSpec,
) -> impl Iterator<Item = ToolSpec> {
    SHARED.design_tools.iter().map(spec)
}
