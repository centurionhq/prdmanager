//! The person's click on a card about designs (`card-confirm.ts`, `delivery-card.ts`,
//! `design-system-card.ts`, `exchange-card.ts`, `content-card.ts`): the only thing that changes, publishes,
//! exports or brings in a design from a conversation, with their permissions. What the card showed is what
//! is done, and what may be refused before anything is made gives the card back.

mod delivery;
mod exchange;
mod jobs;
mod several;
mod systems;

pub(in crate::agent::construir) use jobs::change_design;
pub(in crate::agent::construir) use several::several_designs;

use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::super::cards::{Applying, Failed, Made};
use crate::{
    auth::ProjectAccess,
    design::routes::{self, Route},
    error::ApiError,
    permissions::Action,
    state::AppState,
};

/// Whether this module answers the card.
pub(in crate::agent::construir) fn handles(action: &str) -> bool {
    matches!(
        action,
        "generate_variants"
            | "choose_variant"
            | "duplicate_design"
            | "send_comments"
            | "link_design"
            | "unlink_design"
            | "publish_document"
            | "approve_designs"
            | "approval_denied"
            | "design_system"
            | "export_design"
            | "import_design"
            | "create_imported_design"
            | "save_user_content"
            | "review_user_content"
    )
}

fn confirmed(click: &Map<String, Value>) -> bool {
    click.get("confirmed") == Some(&Value::Bool(true))
}

fn action_of(card: &Value) -> &str {
    card["action"].as_str().unwrap_or_default()
}

/// What can be refused is refused while the card is still pending.
pub(in crate::agent::construir) async fn check(
    state: &AppState,
    access: &ProjectAccess,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<(), ApiError> {
    let yes = confirmed(click);
    match action_of(card) {
        "choose_variant"
        | "link_design"
        | "unlink_design"
        | "import_design"
        | "create_imported_design"
        | "save_user_content" => access.require(Action::EditDocument),
        "publish_document" | "approve_designs" => access.require(Action::Publish),
        // It only says why there is no button.
        "approval_denied" => Err(ApiError::forbidden()),
        "export_design" => access.require(Action::View),
        "review_user_content" => access.require(Action::ManageProjectSettings),
        "generate_variants" | "duplicate_design" if yes => access.require(Action::EditDocument),
        "send_comments" if yes => {
            access.require(Action::UseAgent)?;
            access.require(Action::EditDocument)
        }
        "design_system" if yes => systems::check(state, access, card, click).await,
        _ => Ok(()),
    }
}

fn said(message: impl Into<String>) -> Made {
    Made {
        user_message: message.into(),
        ..Made::default()
    }
}

fn nothing(error: impl Into<ApiError>) -> Failed {
    Failed::NothingMade(error.into())
}

fn conflict(message: impl Into<String>) -> Failed {
    Failed::NothingMade(ApiError::conflict(message.into()))
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

/// A design of this conversation, as a card reaches it.
struct Own {
    id: Uuid,
    title: String,
    kind: String,
    revision: i32,
    document: Option<Uuid>,
    anchor: Option<String>,
}

type OwnRow = (Uuid, String, String, i32, Option<Uuid>, Option<String>);

/// The design of this conversation, or nothing: a card cannot reach another one's.
async fn own(applying: &Applying<'_>, id: &str) -> Result<Option<Own>, ApiError> {
    let Ok(id) = Uuid::parse_str(id) else {
        return Ok(None);
    };
    let mut tx = applying.state.tenant(&applying.access.org_id).await?;
    let found: Option<OwnRow> = sqlx::query_as(
        "SELECT id, title, kind::text, revision, document_id, section_anchor \
         FROM design_projects WHERE id = $1 AND project_id = $2 AND conversation_id = $3",
    )
    .bind(id)
    .bind(applying.project)
    .bind(applying.conversation)
    .fetch_optional(&mut *tx)
    .await?;
    Ok(
        found.map(|(id, title, kind, revision, document, anchor)| Own {
            id,
            title,
            kind,
            revision,
            document,
            anchor,
        }),
    )
}

/// Asks a route of the designs for what the card showed; a route that would not says so as a conflict.
async fn route(
    applying: &Applying<'_>,
    route: Route,
    params: &[(&str, &str)],
    body: &Value,
    refused: &str,
) -> Result<Value, Failed> {
    let mut all = vec![("org_slug", applying.slug)];
    all.extend_from_slice(params);
    let parts = applying.parts.clone();
    routes::invoke(
        applying.state,
        applying.access,
        parts,
        route,
        &all,
        body,
        None,
    )
    .await
    .map_err(nothing)?
    .ok_or_else(|| conflict(refused))
}

/// What is saved, or reviewed, of the project's own skills and templates.
async fn content(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    const GONE: &str = "one of those files is no longer attached to this conversation";
    let title = text(card, "title");
    if action_of(card) == "review_user_content" {
        let approved = confirmed(click);
        let mut body = json!({
            "version": card["version"],
            "decision": if approved { "approved" } else { "rejected" },
        });
        if let Some(reason) = click.get("reason").and_then(Value::as_str) {
            if !approved && !reason.trim().is_empty() {
                body["reason"] = reason.trim().into();
            }
        }
        let params = [("content_id", text(card, "contentId"))];
        let changed = "Cambió o ya se revisó: pedime de nuevo la revisión.";
        route(applying, Route::Review, &params, &body, changed).await?;
        return Ok(said(if approved {
            "Confirmé: quedó aprobada."
        } else {
            "Confirmé: quedó rechazada."
        }));
    }
    if !confirmed(click) {
        return Ok(said("No, no lo crees."));
    }
    let when = click
        .get("when")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|when| !when.is_empty())
        .unwrap_or_else(|| text(card, "when"));
    let refused = "No se pudo guardar: los archivos o el nombre no se aceptan, o el proyecto ya tiene el máximo.";
    let saved = if let Some(design) = card["designId"].as_str() {
        if own(applying, design).await.map_err(nothing)?.is_none() {
            return Err(conflict(
                "that design is no longer part of this conversation",
            ));
        }
        let body = json!({ "name": title, "when": when });
        let params = [("design_id", design)];
        route(applying, Route::SaveTemplate, &params, &body, refused).await?
    } else {
        let mut files = Vec::new();
        let ids = card["attachmentIds"].as_array().into_iter().flatten();
        for id in ids.filter_map(Value::as_str) {
            let mut tx = applying
                .state
                .tenant(&applying.access.org_id)
                .await
                .map_err(nothing)?;
            let found: Option<(String, Option<String>)> = sqlx::query_as(
                "SELECT name, extracted_text FROM attachments \
                 WHERE id::text = $1 AND conversation_id = $2",
            )
            .bind(id)
            .bind(applying.conversation)
            .fetch_optional(&mut *tx)
            .await
            .map_err(nothing)?;
            match found {
                Some((name, Some(content))) => {
                    files.push(json!({ "path": name, "content": content }));
                }
                _ => return Err(conflict(GONE)),
            }
        }
        let body = json!({
            "type": card["contentType"], "name": title, "when": when,
            "kinds": card["kinds"], "files": files,
        });
        route(applying, Route::Upload, &[], &body, refused).await?
    };
    Ok(said(format!(
        "Confirmé: quedó pendiente de aprobación {}.",
        text(&saved, "id")
    )))
}

/// Does what a claimed card asked for.
pub(in crate::agent::construir) async fn apply(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    let action = action_of(card);
    match action {
        "choose_variant" if !confirmed(click) => jobs::discard_variants(applying, card).await,
        "export_design" | "import_design" | "create_imported_design" => {
            exchange::apply(applying, card, click).await
        }
        "link_design" | "unlink_design" | "publish_document" | "approve_designs" => {
            delivery::apply(applying, card, click).await
        }
        "save_user_content" | "review_user_content" => content(applying, card, click).await,
        _ if !confirmed(click) => Ok(said("No, no lo crees.")),
        "design_system" => systems::apply(applying, card, click).await,
        "generate_variants" => jobs::variants(applying, card).await,
        "choose_variant" => jobs::choose_variant(applying, card, click).await,
        "duplicate_design" => jobs::duplicate(applying, card, click).await,
        "send_comments" => jobs::send_comments(applying, card).await,
        _ => Err(nothing(ApiError::conflict(
            "that card is no longer pending",
        ))),
    }
}
