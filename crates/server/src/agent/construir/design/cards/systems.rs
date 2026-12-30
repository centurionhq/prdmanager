//! The click on a design system card (`design-system-card.ts`): the only thing that writes a system
//! from a conversation. What the model proposed is in the card; names and files the person adds come with
//! the answer and are untrusted.

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{conflict, nothing, said, text};
use crate::{
    agent::construir::cards::{Applying, Failed, Made},
    auth::ProjectAccess,
    construir::cards::CARD,
    design::chat::{self, Found, Missed},
    error::ApiError,
    permissions::Action,
    quotas::{self, Breakdown, Bucket},
    state::AppState,
};

const NAME_MAX: usize = 80;
const NOTHING: &str = "Ahí no encontré tokens (variables CSS o JSON de tokens) ni un DESIGN.md que pueda leer, así que no se creó nada.";

pub(super) async fn check(
    state: &AppState,
    access: &ProjectAccess,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<(), ApiError> {
    let change = &card["change"];
    let operation = text(change, "operation");
    access.require(if operation == "approve" {
        Action::ManageProjectSettings
    } else {
        Action::EditDocument
    })?;
    if operation == "activate"
        && access.require(Action::ManageProjectSettings).is_err()
        && chat::activation_needs_admin(state, access, text(change, "systemId")).await?
    {
        return Err(ApiError::forbidden());
    }
    if operation == "from_files" && uploaded(click).is_none() {
        return Err(ApiError::validation("attach the files again"));
    }
    if operation == "import" && click.get("archive").and_then(Value::as_str).is_none() {
        return Err(ApiError::validation("attach the .zip again"));
    }
    Ok(())
}

/// The files the person attached to the answer: names that could start no line of a prompt.
fn uploaded(click: &Map<String, Value>) -> Option<Vec<(String, String)>> {
    let files = click.get("files")?.as_array()?;
    if !(1..=5).contains(&files.len()) {
        return None;
    }
    files
        .iter()
        .map(|file| {
            let name = file["name"].as_str().filter(|name| {
                (1..=100).contains(&name.len())
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_. -".contains(&b))
            })?;
            let content = file["content"]
                .as_str()
                .filter(|content| content.encode_utf16().count() <= 100_000)?;
            Some((name.to_owned(), content.to_owned()))
        })
        .collect()
}

/// What a card left behind: what the person's message says and what the canvas shows.
fn written(message: String, view: &Value) -> Made {
    Made {
        opening: vec![json!({ "type": "design_system", "view": view })],
        ..said(message)
    }
}

fn named(click: &Map<String, Value>, fallback: &str) -> String {
    let name = click
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(fallback);
    crate::agent::construir::tools::cut(name, NAME_MAX).to_owned()
}

async fn existing(applying: &Applying<'_>, id: &str) -> Result<Found, Failed> {
    chat::find_system(applying.state, applying.access, id)
        .await
        .map_err(nothing)?
        .ok_or_else(|| nothing(ApiError::not_found()))
}

/// A system made from a conversation spends the design quota, by what is written (about four characters
/// a token). What is not created is not charged, and without quota the card stays to be answered.
async fn create(
    applying: &mut Applying<'_>,
    document: Value,
    origin: &Value,
) -> Result<Made, Failed> {
    let document = chat::cleaned(document).map_err(conflict)?;
    let tokens = i64::try_from(document.to_string().len().div_ceil(4)).unwrap_or(i64::MAX);
    let (pool, org, day) = (
        applying.state.pool(),
        &applying.access.org_id,
        quotas::today(),
    );
    let reserved = quotas::reserve(pool, org, tokens, &applying.limits, day, Bucket::Design)
        .await
        .map_err(nothing)?;
    if reserved.is_err() {
        return Err(Failed::NothingMade(ApiError::rate_limited_because(
            "this organization has used its design quota for today",
        )));
    }
    let made = chat::create_system(applying.state, applying.access, document, origin).await;
    let made = match made {
        Ok(made) => made,
        Err(error) => {
            let none = Breakdown::default();
            if quotas::reconcile(pool, org, tokens, 0, day, Bucket::Design, none)
                .await
                .is_err()
            {
                tracing::warn!("a reservation of the design quota was not given back");
            }
            return Err(Failed::NothingMade(error));
        }
    };
    let id = made.id.to_string();
    let metadata = json!({ "via": "construir", "version": made.version });
    applying.audit("design_system.created", &id, metadata).await;
    Ok(written(
        format!("Confirmé: se creó el borrador de design system {id}."),
        &json!({ "view": "system", "id": id, "name": made.name }),
    ))
}

/// Someone else saved while the card was waiting: nothing is written, and the history shows what there is.
async fn moved(applying: &Applying<'_>, id: &str, what: &str) -> Result<Made, Failed> {
    let current = existing(applying, id).await?;
    Ok(written(
        format!(
            "No se {what} {id}: hay una versión {} más nueva. No se pisó nada.",
            current.version
        ),
        &json!({ "view": "history", "id": id, "name": current.name, "newer": current.version }),
    ))
}

/// Reads the site or the repository through the single egress and makes the draft.
async fn from_source(
    applying: &mut Applying<'_>,
    request: &Value,
    name: &str,
) -> Result<Made, Failed> {
    let (state, access, slug) = (applying.state, applying.access, applying.slug);
    let refused = chat::import_refusal(state, access, slug, applying.parts.clone(), request);
    if let Some(message) = refused {
        return Err(conflict(message));
    }
    let gathered = chat::gather(state, access, slug, applying.parts.clone(), request)
        .await
        .map_err(|missed| match missed {
            Missed::Source(message) => conflict(message),
            Missed::Broken(error) => Failed::NothingMade(error),
        })?;
    let files = chat::readable(&gathered.files);
    let document = chat::from_files(name, &files)
        .filter(|document| !chat::says_nothing(document))
        .ok_or_else(|| conflict(NOTHING))?;
    let source = if request["source"] == "url" {
        text(request, "url")
    } else {
        text(request, "repository")
    };
    let reference = crate::agent::construir::tools::cut(source, 200);
    create(
        applying,
        document,
        &json!({ "kind": "import", "ref": reference }),
    )
    .await
}

async fn edit(applying: &mut Applying<'_>, change: &Value) -> Result<Made, Failed> {
    let id = text(change, "systemId");
    let current = existing(applying, id).await?;
    let version = i32::try_from(change["version"].as_i64().unwrap_or_default()).unwrap_or_default();
    let uuid = Uuid::parse_str(id).map_err(|_| nothing(ApiError::not_found()))?;
    if current.version != version {
        return moved(applying, id, "guardó").await;
    }
    let document = chat::with_changes(current.document, &change["changes"]);
    let document = chat::cleaned(document).map_err(conflict)?;
    let saved = chat::save_system(applying.state, applying.access, uuid, version, document)
        .await
        .map_err(nothing)?;
    let Some(saved) = saved else {
        return moved(applying, id, "guardó").await;
    };
    let metadata = json!({ "via": "construir", "version": saved.version });
    applying.audit("design_system.edited", id, metadata).await;
    Ok(written(
        format!("Confirmé: se guardó la versión {} de {id}.", saved.version),
        &json!({ "view": "system", "id": id, "name": saved.name }),
    ))
}

async fn approve(applying: &mut Applying<'_>, change: &Value) -> Result<Made, Failed> {
    let id = text(change, "systemId");
    let version = i32::try_from(change["version"].as_i64().unwrap_or_default()).unwrap_or_default();
    let uuid = Uuid::parse_str(id).map_err(|_| nothing(ApiError::not_found()))?;
    let approved = chat::approve_system(applying.state, applying.access, uuid, version)
        .await
        .map_err(nothing)?;
    let Some(approved) = approved else {
        return moved(applying, id, "aprobó").await;
    };
    let metadata = json!({ "via": "construir", "version": version });
    applying.audit("design_system.approved", id, metadata).await;
    Ok(written(
        format!("Confirmé: aprobé la versión {version} de {id}."),
        &json!({ "view": "history", "id": id, "name": approved.name, "approved": true }),
    ))
}

async fn activate(applying: &mut Applying<'_>, id: &str) -> Result<Made, Failed> {
    let found = existing(applying, id).await?;
    if !found.shipped {
        let uuid = Uuid::parse_str(id).map_err(|_| nothing(ApiError::not_found()))?;
        let mut tx = applying
            .state
            .tenant(&applying.access.org_id)
            .await
            .map_err(nothing)?;
        let ready: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM design_system_versions \
             WHERE system_id = $1 AND approved_by IS NOT NULL)",
        )
        .bind(uuid)
        .fetch_one(&mut *tx)
        .await
        .map_err(nothing)?;
        if !ready {
            return Err(conflict(
                "only an approved design system can be the project default",
            ));
        }
    }
    chat::set_default(applying.state, applying.access, id)
        .await
        .map_err(nothing)?;
    let metadata = json!({ "via": "construir" });
    applying
        .audit("design_system.activated", id, metadata)
        .await;
    Ok(written(
        format!("Confirmé: quedó por defecto {id}."),
        &json!({ "view": "catalog" }),
    ))
}

pub(super) async fn apply(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    // Read again against its schema: what a card holds decides what is written.
    let card = CARD(card).ok_or_else(|| conflict("that card is no longer pending"))?;
    let change = &card["change"];
    let title = text(&card, "title");
    match text(change, "operation") {
        "create" => {
            let name = named(click, title);
            let from = change["from"]["id"].as_str();
            let base = match from {
                Some(id) => existing(applying, id).await?.document,
                None => chat::blank(&name),
            };
            let mut document = chat::with_changes(base, &change["changes"]);
            document["name"] = name.into();
            let mut origin = json!({ "kind": "conversation" });
            if let Some(from) = from {
                origin["ref"] = from.into();
            }
            create(applying, document, &origin).await
        }
        "duplicate" => {
            let source = existing(applying, text(change, "systemId")).await?;
            // As Node: the name is the proposal's, not one written on the card.
            let fallback = format!("{} (copia)", source.name);
            let name = change["changes"]["name"]
                .as_str()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .unwrap_or(&fallback);
            let name = crate::agent::construir::tools::cut(name, NAME_MAX).to_owned();
            let mut document = chat::with_changes(source.document, &change["changes"]);
            document["name"] = name.into();
            let origin = json!({ "kind": "conversation", "ref": source.id });
            create(applying, document, &origin).await
        }
        "from_files" => {
            let files = uploaded(click).unwrap_or_default();
            let document = chat::from_files(&named(click, title), &files)
                .ok_or_else(|| conflict("those files hold nothing a design system is made of"))?;
            create(applying, document, &json!({ "kind": "files" })).await
        }
        "from_source" => {
            let name = named(click, title);
            from_source(applying, &change["request"], &name).await
        }
        "import" => {
            let mut document = click
                .get("archive")
                .and_then(Value::as_str)
                .and_then(|archive| STANDARD.decode(archive).ok())
                .and_then(|archive| chat::unpack(&archive))
                .ok_or_else(|| conflict("that .zip is not an exported design system"))?;
            // The name the person wrote goes in with the system.
            let own = document["name"].as_str().unwrap_or_default().to_owned();
            document["name"] = named(click, &own).into();
            create(applying, document, &json!({ "kind": "import" })).await
        }
        "edit" => edit(applying, change).await,
        "approve" => approve(applying, change).await,
        "activate" => activate(applying, text(change, "systemId")).await,
        _ => Err(conflict("that card is no longer pending")),
    }
}
