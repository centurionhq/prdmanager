//! The click on an export or import card (`exchange-card.ts`): the only thing that queues an export,
//! reads something from outside or makes a design of it from a conversation. What was fetched is held in
//! the card the server keeps: the person looks at it and confirms again before a design exists.

use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{confirmed, conflict, nothing, own, said, text};
use crate::{
    agent::construir::{
        cards::{Applying, Failed, Made},
        tools::cut,
    },
    construir::cards::CARD,
    design::chat::{self, Missed},
    error::ApiError,
};

const NOTE_MAX: usize = 500;
const MAX_NOTES: usize = 20;

/// The person's answer, and what the model is told of the card: never the fetched content.
fn effect(card: &Value, message: impl Into<String>, next: Option<Value>) -> Made {
    Made {
        answered_card: Some(json!({ "action": card["action"], "title": card["title"] })),
        card: next,
        ..said(message)
    }
}

async fn export(applying: &mut Applying<'_>, card: &Value) -> Result<Made, Failed> {
    let design = own(applying, text(card, "designId"))
        .await
        .map_err(nothing)?
        .ok_or_else(|| conflict("that design is no longer part of this conversation"))?;
    let mut request = json!({ "format": card["format"] });
    if card["viewport"].is_string() {
        request["viewport"] = card["viewport"].clone();
    }
    let job = crate::exports::queue(applying.state, applying.access, design.id, &request)
        .await
        .map_err(Failed::NothingMade)?;
    Ok(effect(
        card,
        format!("Confirmé: se encoló la exportación {job}."),
        None,
    ))
}

async fn keep(
    applying: &mut Applying<'_>,
    card: &Value,
    title: &str,
    files: &[(String, String)],
    source: &str,
) -> Result<Made, Failed> {
    let design = chat::create_imported(
        applying.state,
        applying.access,
        applying.slug,
        applying.parts.clone(),
        title,
        files,
        applying.conversation,
    )
    .await
    .map_err(Failed::NothingMade)?;
    let id = design.to_string();
    let metadata = json!({ "source": source, "via": "construir" });
    applying.audit("design.imported", &id, metadata).await;
    Ok(effect(
        card,
        format!("Confirmé: se creó el diseño {id}."),
        None,
    ))
}

/// The files the person left ticked, never one the card did not name.
fn chosen(request: &Value, paths: Option<&Value>) -> Result<Value, Failed> {
    let Some(paths) = paths.and_then(Value::as_array) else {
        return Ok(request.clone());
    };
    let offered = request["paths"].as_array().cloned().unwrap_or_default();
    if request["source"] != "repository" || paths.iter().any(|path| !offered.contains(path)) {
        return Err(nothing(ApiError::validation(
            "the card does not offer those files",
        )));
    }
    let mut chosen = request.clone();
    chosen["paths"] = offered
        .into_iter()
        .filter(|path| paths.contains(path))
        .collect();
    Ok(chosen)
}

/// The card offered again, with why nothing was brought.
fn again(card: &Value, request: &Value, failure: &str) -> Made {
    let mut next = card.clone();
    next["id"] = Uuid::new_v4().to_string().into();
    next["request"] = request.clone();
    next["failure"] = cut(failure, NOTE_MAX).into();
    effect(card, "No se importó nada.", CARD(&next))
}

async fn import(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    let request = chosen(&card["request"], click.get("paths"))?;
    let (state, access, slug) = (applying.state, applying.access, applying.slug);
    let refused = chat::import_refusal(state, access, slug, applying.parts.clone(), &request);
    if let Some(message) = refused {
        return Err(conflict(message));
    }
    // Reading from outside creates nothing: a failure is answered in the conversation.
    let gathered = match chat::gather(state, access, slug, applying.parts.clone(), &request).await {
        Ok(gathered) => gathered,
        Err(Missed::Source(message)) => return Ok(again(card, &request, &message)),
        Err(Missed::Broken(error)) => return Err(Failed::NothingMade(error)),
    };
    if let Err(message) = chat::storable(state, &access.org_id, &gathered.files) {
        return Ok(again(card, &request, &message));
    }
    let source = text(&request, "source");
    // A capture asks nothing of the network and holds nothing to look at first.
    if source == "capture" {
        return keep(applying, card, &gathered.title, &gathered.files, source).await;
    }
    let title: String = gathered
        .title
        .split(|c: char| c.is_control())
        .collect::<Vec<_>>()
        .join(" ");
    let title = cut(title.trim(), 200);
    let next = json!({
        "id": Uuid::new_v4().to_string(), "kind": "confirm", "action": "create_imported_design",
        "title": if title.is_empty() { "Importado" } else { title },
        "source": source,
        "notes": gathered.notes.iter().take(MAX_NOTES)
            .map(|note| cut(note, NOTE_MAX)).collect::<Vec<_>>(),
        "files": gathered.files.iter()
            .map(|(path, content)| json!({ "path": path, "content": content }))
            .collect::<Vec<_>>(),
    });
    let next = CARD(&next).ok_or_else(|| conflict("Lo que hay ahí no se puede mostrar."))?;
    Ok(effect(
        card,
        "Confirmé: traje la vista previa. Todavía no se creó nada.",
        Some(next),
    ))
}

pub(super) async fn apply(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    if !confirmed(click) {
        return Ok(effect(card, "No, no lo crees.", None));
    }
    match text(card, "action") {
        "export_design" => export(applying, card).await,
        "import_design" => import(applying, card, click).await,
        _ => {
            let files: Vec<(String, String)> = card["files"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|file| {
                    (
                        text(file, "path").to_owned(),
                        text(file, "content").to_owned(),
                    )
                })
                .collect();
            let title = text(card, "title").to_owned();
            keep(applying, card, &title, &files, text(card, "source")).await
        }
    }
}
