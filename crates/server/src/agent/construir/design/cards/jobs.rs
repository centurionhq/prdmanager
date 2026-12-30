//! The cards that queue generation jobs or make designs out of others: a change, the comments sent
//! together, the variants and a copy (`design/variants.ts`, `design/copy.ts`).

use chrono::{DateTime, NaiveTime, Utc};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{conflict, nothing, own, route, said, text, Own};
use crate::{
    agent::construir::cards::{Applying, Failed, Made},
    construir::cards::CARD,
    design::{
        pins, routes::Route, Author, DesignError, DesignErrorCode, DesignStore, NativeScreens,
        NewDesign, Origin,
    },
    error::ApiError,
    jobs::{JobsError, Limit, NewJob, Queue},
};

const MAX_QUEUED_JOBS: i64 = 5;
const LIMIT_REACHED: &str = "this organization has used its daily design jobs";
const QUEUE_FULL: &str =
    "this organization already has as many design jobs waiting as it may; wait for one to start or cancel one";
const GONE: &str = "Ese diseño ya no es parte de esta conversación.";
const LETTERS: [&str; 3] = ["A", "B", "C"];
const TITLE_MAX: usize = 200;

fn since() -> DateTime<Utc> {
    Utc::now().date_naive().and_time(NaiveTime::MIN).and_utc()
}

fn limit(applying: &Applying<'_>) -> Limit<'static> {
    Limit {
        since: since(),
        max: applying.state.settings().design_env.jobs_per_day(),
        max_queued: Some(MAX_QUEUED_JOBS),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    }
}

fn queue(applying: &Applying<'_>) -> Queue {
    Queue::new(applying.state.pool().clone(), &applying.access.org_id)
}

fn store(applying: &Applying<'_>) -> DesignStore {
    let pool = applying.state.pool().clone();
    DesignStore::new(
        pool,
        &applying.access.org_id,
        std::sync::Arc::new(NativeScreens),
    )
}

fn queued<T>(made: Result<Option<T>, JobsError>) -> Result<T, Failed> {
    let limited = |message| Failed::NothingMade(ApiError::rate_limited_because(message));
    match made {
        Ok(Some(made)) => Ok(made),
        Ok(None) => Err(limited(LIMIT_REACHED)),
        Err(JobsError::QueueFull) => Err(limited(QUEUE_FULL)),
        Err(error @ JobsError::DesignBusy) => Err(conflict(error.to_string())),
        Err(JobsError::Database(error)) => Err(nothing(error)),
    }
}

async fn enqueue(applying: &Applying<'_>, design: Uuid, request: Value) -> Result<(), Failed> {
    let job = NewJob::new(design, request, &applying.access.user_id);
    queued(queue(applying).create(&job, &limit(applying)).await).map(|_| ())
}

/// `generate_design` over a design of the conversation.
pub(in crate::agent::construir) async fn change_design(
    applying: &mut Applying<'_>,
    card: &Value,
    design: &str,
) -> Result<Made, Failed> {
    let found = own(applying, design).await.map_err(nothing)?;
    let found =
        found.ok_or_else(|| conflict("that design is no longer part of this conversation"))?;
    let request = json!({ "brief": card["brief"], "change": true, "baseRevision": found.revision });
    enqueue(applying, found.id, request).await?;
    let id = found.id.to_string();
    let metadata = json!({ "kind": found.kind, "via": "construir" });
    applying.audit("design.requested", &id, metadata).await;
    Ok(said(format!("Confirmé: se encoló el diseño {id}.")))
}

pub(super) async fn send_comments(
    applying: &mut Applying<'_>,
    card: &Value,
) -> Result<Made, Failed> {
    let design = text(card, "designId");
    if own(applying, design).await.map_err(nothing)?.is_none() {
        return Err(conflict(
            "that design is no longer part of this conversation",
        ));
    }
    let ids = card["commentIds"].as_array().map_or(0, Vec::len);
    let body = json!({ "commentIds": card["commentIds"] });
    let refused = "No se pudieron enviar: alguno ya está resuelto o está en un elemento bloqueado, o no queda lugar para otro trabajo.";
    let params = [("design_id", design)];
    let sent = route(applying, Route::SendComments, &params, &body, refused).await?;
    let metadata = json!({ "comments": ids, "via": "construir" });
    applying.audit("design.requested", design, metadata).await;
    Ok(said(format!(
        "Confirmé: se encoló el envío de los comentarios {}.",
        text(&sent["job"], "id")
    )))
}

async fn files_of(applying: &Applying<'_>, design: Uuid) -> Result<Vec<(String, String)>, Failed> {
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(nothing)?;
    sqlx::query_as("SELECT path, content FROM design_files WHERE design_id = $1 ORDER BY path")
        .bind(design)
        .fetch_all(&mut *tx)
        .await
        .map_err(nothing)
}

fn borrowed(files: &[(String, String)]) -> Vec<(&str, &str)> {
    files
        .iter()
        .map(|(path, content)| (path.as_str(), content.as_str()))
        .collect()
}

/// The first `units` UTF-16 units, on a character.
fn cut(value: &str, units: usize) -> &str {
    crate::agent::construir::tools::cut(value, units)
}

fn author(applying: &Applying<'_>, summary: &str) -> Author {
    Author::new(&applying.access.user_id, Origin::Agent, summary)
}

/// Takes what was made off the board and stops what was to be generated for it. Best effort.
async fn withdraw(applying: &Applying<'_>, designs: &[Uuid]) -> Result<(), ApiError> {
    let mut tx = applying.state.tenant(&applying.access.org_id).await?;
    let active: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM agent_jobs WHERE design_id = ANY($1) AND status IN ('queued', 'running')",
    )
    .bind(designs)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    let queue = queue(applying);
    for job in active {
        queue.request_cancel(job).await?;
    }
    let mut tx = applying.state.tenant(&applying.access.org_id).await?;
    sqlx::query(
        "UPDATE design_projects SET conversation_id = NULL, document_id = NULL, updated_at = now() \
         WHERE id = ANY($1) AND project_id = $2",
    )
    .bind(designs)
    .bind(applying.project)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// Refuses before anything is made when `count` more jobs would not all fit the day or the queue.
async fn assert_fit(applying: &Applying<'_>, count: usize) -> Result<(), Failed> {
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(nothing)?;
    let (today, waiting): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE created_at >= $2), count(*) FILTER (WHERE status = 'queued') \
         FROM agent_jobs WHERE org_id = $1 AND kind = 'design'",
    )
    .bind(&applying.access.org_id)
    .bind(since())
    .fetch_one(&mut *tx)
    .await
    .map_err(nothing)?;
    let count = i64::try_from(count).unwrap_or(i64::MAX);
    let limited = |message| Failed::NothingMade(ApiError::rate_limited_because(message));
    if today.saturating_add(count) > applying.state.settings().design_env.jobs_per_day() {
        return Err(limited(LIMIT_REACHED));
    }
    if waiting.saturating_add(count) > MAX_QUEUED_JOBS {
        return Err(limited(QUEUE_FULL));
    }
    Ok(())
}

fn variant_title(base: &str, position: usize, name: &str) -> String {
    let tail = format!(" · variante {}, {name}", LETTERS[position.min(2)]);
    let room = TITLE_MAX.saturating_sub(tail.encode_utf16().count());
    format!("{}{tail}", cut(base, room))
}

/// What every variant of a card is made from.
struct From<'a> {
    base: Option<Own>,
    files: Vec<(String, String)>,
    title: String,
    document: Option<Uuid>,
    card: &'a Value,
}

/// One variant: a design of the conversation and its job. The design is pushed to `made` as soon as it
/// exists, so it can be withdrawn.
async fn variant(
    applying: &Applying<'_>,
    from: &From<'_>,
    position: usize,
    asked: &Value,
    made: &mut Vec<(Uuid, String)>,
) -> Result<(), Failed> {
    let card = from.card;
    let name = text(asked, "name");
    let title = variant_title(&from.title, position, name);
    let brief = format!("{}\n\n{}", text(card, "brief"), text(asked, "brief"));
    let kind = match &from.base {
        Some(base) => base.kind.as_str(),
        None => text(card, "designKind"),
    };
    let anchor = match &from.base {
        Some(base) => base.anchor.as_deref(),
        None => from.document.and(card["sectionAnchor"].as_str()),
    };
    let design = NewDesign {
        conversation: Some(applying.conversation),
        document: from.document,
        section_anchor: anchor,
        ..NewDesign::new(applying.project, &title, kind, &applying.access.user_id)
    };
    if from.base.is_none() {
        let request = json!({ "brief": brief });
        let user = &applying.access.user_id;
        let job = queued(
            queue(applying)
                .create_with_new_design(&design, &request, user, &limit(applying))
                .await,
        )?;
        made.push((job.design_id, name.to_owned()));
        return Ok(());
    }
    let store = store(applying);
    let copy = store
        .create(design)
        .await
        .map_err(|error| nothing(ApiError::internal(error.to_string())))?;
    made.push((copy, name.to_owned()));
    let summary = format!("Parte de «{}»", from.title);
    let summary = author(applying, cut(&summary, TITLE_MAX));
    let revision = store
        .replace_files(copy, &borrowed(&from.files), &summary)
        .await
        .map_err(|error| conflict(error.to_string()))?;
    let request = json!({ "brief": brief, "change": true, "baseRevision": revision });
    enqueue(applying, copy, request).await
}

async fn document_of(applying: &Applying<'_>) -> Result<Option<Uuid>, Failed> {
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(nothing)?;
    sqlx::query_scalar("SELECT document_id FROM agent_conversations WHERE id = $1")
        .bind(applying.conversation)
        .fetch_one(&mut *tx)
        .await
        .map_err(nothing)
}

pub(super) async fn variants(applying: &mut Applying<'_>, card: &Value) -> Result<Made, Failed> {
    let base = match card["designId"].as_str() {
        Some(id) => {
            let found = own(applying, id).await.map_err(nothing)?;
            Some(found.ok_or_else(|| conflict(GONE))?)
        }
        None => None,
    };
    let files = match &base {
        Some(base) => files_of(applying, base.id).await?,
        None => Vec::new(),
    };
    if base.is_some() && files.is_empty() {
        return Err(conflict("Ese diseño todavía no tiene pantallas."));
    }
    let asked = card["variants"].as_array().cloned().unwrap_or_default();
    assert_fit(applying, asked.len()).await?;
    let title = base
        .as_ref()
        .map_or_else(|| text(card, "title").to_owned(), |base| base.title.clone());
    let from = From {
        base,
        files,
        title,
        document: document_of(applying).await?,
        card,
    };
    let mut made = Vec::new();
    for (position, entry) in asked.iter().enumerate() {
        if let Err(failed) = variant(applying, &from, position, entry, &mut made).await {
            let designs: Vec<Uuid> = made.iter().map(|(id, _)| *id).collect();
            if withdraw(applying, &designs).await.is_err() {
                tracing::warn!("variants that could not be made were not withdrawn");
            }
            return Err(failed);
        }
    }
    let kind = text(card, "designKind");
    for (id, _) in &made {
        let metadata = json!({ "kind": kind, "via": "construir" });
        applying
            .audit("design.requested", &id.to_string(), metadata)
            .await;
    }
    let mut next = json!({
        "id": Uuid::new_v4().to_string(), "kind": "confirm", "action": "choose_variant",
        "title": from.title,
        "variants": made.iter().map(|(id, name)| json!({ "designId": id, "name": name }))
            .collect::<Vec<_>>(),
    });
    if let Some(base) = &from.base {
        next["baseDesignId"] = base.id.to_string().into();
    }
    let ids: Vec<String> = made.iter().map(|(id, _)| id.to_string()).collect();
    Ok(Made {
        card: CARD(&next),
        ..said(format!(
            "Confirmé: se encolaron las variantes {}.",
            ids.join(", ")
        ))
    })
}

fn variants_of(card: &Value) -> Vec<(Uuid, String)> {
    card["variants"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|variant| {
            let id = Uuid::parse_str(variant["designId"].as_str()?).ok()?;
            Some((id, text(variant, "name").to_owned()))
        })
        .collect()
}

pub(super) async fn discard_variants(
    applying: &mut Applying<'_>,
    card: &Value,
) -> Result<Made, Failed> {
    // One already off the board, or of another conversation, is left alone.
    let mut ours = Vec::new();
    for (id, _) in variants_of(card) {
        if own(applying, &id.to_string())
            .await
            .map_err(nothing)?
            .is_some()
        {
            ours.push(id);
        }
    }
    withdraw(applying, &ours)
        .await
        .map_err(Failed::NothingMade)?;
    Ok(said("Descarté las variantes."))
}

/// The status of the newest job of each design.
async fn statuses(
    applying: &Applying<'_>,
    designs: &[Uuid],
) -> Result<Vec<(Uuid, String)>, Failed> {
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(nothing)?;
    sqlx::query_as(
        "SELECT DISTINCT ON (design_id) design_id, status::text FROM agent_jobs \
         WHERE design_id = ANY($1) AND kind = 'design' ORDER BY design_id, created_at DESC",
    )
    .bind(designs)
    .fetch_all(&mut *tx)
    .await
    .map_err(nothing)
}

/// Writes the variants not chosen into the history of `target`, then the chosen one over them.
async fn write_choice(
    applying: &Applying<'_>,
    target: Uuid,
    others: &[(String, Vec<(String, String)>)],
    chosen: (&[(String, String)], &str),
) -> Result<(), DesignError> {
    let store = store(applying);
    // With something locked only the chosen one is written: the history must not be left on another
    // variant.
    if store.list_locks(target).await?.is_empty() {
        for (summary, files) in others {
            if !files.is_empty() {
                let summary = author(applying, summary);
                store
                    .replace_files(target, &borrowed(files), &summary)
                    .await?;
            }
        }
    }
    let summary = author(applying, chosen.1);
    store
        .replace_files(target, &borrowed(chosen.0), &summary)
        .await
        .map(|_| ())
}

pub(super) async fn choose_variant(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    let variants = variants_of(card);
    let wanted = click.get("variant").and_then(Value::as_str);
    let position = variants
        .iter()
        .position(|(id, _)| Some(id.to_string().as_str()) == wanted)
        .ok_or_else(|| conflict("Elegí una de las variantes de la tarjeta."))?;
    let base = card["baseDesignId"].as_str();
    let mut involved: Vec<Uuid> = variants.iter().map(|(id, _)| *id).collect();
    involved.extend(base.and_then(|id| Uuid::parse_str(id).ok()));
    for id in &involved {
        if own(applying, &id.to_string())
            .await
            .map_err(nothing)?
            .is_none()
        {
            return Err(conflict(GONE));
        }
    }
    let status = statuses(applying, &involved).await?;
    let status_of = |id: Uuid| {
        let found = status.iter().find(|(design, _)| *design == id);
        found.map(|(_, status)| status.as_str())
    };
    if involved
        .iter()
        .any(|id| matches!(status_of(*id), Some("queued" | "running")))
    {
        return Err(conflict("Las variantes todavía se están generando."));
    }
    let (chosen, name) = &variants[position];
    let files = files_of(applying, *chosen).await?;
    if status_of(*chosen) != Some("succeeded") || files.is_empty() {
        return Err(conflict("Esa variante no llegó a generarse."));
    }
    let base = base.and_then(|id| Uuid::parse_str(id).ok());
    let target = base.unwrap_or(*chosen);
    let mut others = Vec::new();
    for (at, (id, name)) in variants.iter().enumerate() {
        if at != position && status_of(*id) == Some("succeeded") {
            let summary = format!("Variante {}, {name} (no elegida)", LETTERS[at.min(2)]);
            others.push((summary, files_of(applying, *id).await?));
        }
    }
    let letter = LETTERS[position.min(2)];
    let summary = format!("Elegiste la variante {letter}, {name}");
    write_choice(applying, target, &others, (&files, &summary))
        .await
        .map_err(|error| match error {
            DesignError::Refused(DesignErrorCode::ElementLocked, _) => {
                conflict("Esa variante cambia un elemento bloqueado: desbloquealo para elegirla.")
            }
            other => conflict(other.to_string()),
        })?;
    if base.is_none() {
        rename(applying, target, text(card, "title")).await?;
    }
    let rest: Vec<Uuid> = variants
        .iter()
        .map(|(id, _)| *id)
        .filter(|id| *id != target)
        .collect();
    withdraw(applying, &rest).await.map_err(Failed::Made)?;
    let id = target.to_string();
    let metadata = json!({ "variant": letter, "via": "construir" });
    applying.audit("design.variant_chosen", &id, metadata).await;
    Ok(said(format!(
        "Confirmé: quedó la variante {letter} en el diseño {id}."
    )))
}

async fn rename(applying: &Applying<'_>, design: Uuid, title: &str) -> Result<(), Failed> {
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(nothing)?;
    sqlx::query("UPDATE design_projects SET title = $2, updated_at = now() WHERE id = $1")
        .bind(design)
        .bind(title)
        .execute(&mut *tx)
        .await
        .map_err(nothing)?;
    tx.commit().await.map_err(nothing)
}

/// The files a version of the design had, or `None` if it is not there.
async fn files_at(
    applying: &Applying<'_>,
    design: Uuid,
    revision: i32,
) -> Result<Option<Vec<(String, String)>>, Failed> {
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(nothing)?;
    let Some(listed) = pins::revision_files(&mut tx, design, revision)
        .await
        .map_err(nothing)?
    else {
        return Ok(None);
    };
    let mut files = Vec::with_capacity(listed.len());
    for file in listed {
        let content: String = sqlx::query_scalar(
            "SELECT content FROM design_file_versions \
             WHERE design_id = $1 AND path = $2 AND version = $3",
        )
        .bind(design)
        .bind(&file.path)
        .bind(file.version)
        .fetch_one(&mut *tx)
        .await
        .map_err(nothing)?;
        files.push((file.path, content));
    }
    Ok(Some(files))
}

pub(super) async fn duplicate(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    let source = own(applying, text(card, "designId"))
        .await
        .map_err(nothing)?
        .ok_or_else(|| conflict(GONE))?;
    let title = click
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| text(card, "title"));
    if title.encode_utf16().count() > TITLE_MAX || title.chars().any(char::is_control) {
        return Err(conflict(
            "Ese nombre no sirve: una línea de hasta 200 caracteres.",
        ));
    }
    let version = card["version"].as_i64().and_then(|v| i32::try_from(v).ok());
    let version = version.unwrap_or_default();
    let files = files_at(applying, source.id, version)
        .await?
        .ok_or_else(|| conflict("Esa versión del diseño ya no está."))?;
    let store = store(applying);
    let design = NewDesign {
        conversation: Some(applying.conversation),
        ..NewDesign::new(
            applying.project,
            title,
            &source.kind,
            &applying.access.user_id,
        )
    };
    let copy = store
        .create(design)
        .await
        .map_err(|error| nothing(ApiError::internal(error.to_string())))?;
    let summary = format!("Copiado de «{}», versión {version}", source.title);
    let summary = author(applying, &summary);
    if let Err(error) = store.replace_files(copy, &borrowed(&files), &summary).await {
        if withdraw(applying, &[copy]).await.is_err() {
            tracing::warn!("a copy that could not be made was not withdrawn");
        }
        return Err(conflict(error.to_string()));
    }
    let id = copy.to_string();
    let metadata = json!({ "from": source.id, "version": version, "via": "construir" });
    applying.audit("design.duplicated", &id, metadata).await;
    Ok(Made {
        opening: vec![json!({
            "type": "design_copy", "designId": copy, "title": title,
            "sourceTitle": card["sourceTitle"], "version": version,
        })],
        ..said(format!("Confirmé: se creó la copia {id}."))
    })
}
