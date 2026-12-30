//! Handing designs to whoever builds (`delivery-card.ts`): associating, publishing and approving. If a
//! design or the document changed since the card was shown, it is refused and asked for again.

use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{confirmed, conflict, nothing, own, route, said, text};
use crate::{
    agent::construir::cards::{Applying, Failed, Made},
    design::{
        pins::{self, Expected},
        routes::Route,
        DESIGNS_CHANGED,
    },
    livedoc::{versions, Doc},
};

pub(super) async fn apply(
    applying: &mut Applying<'_>,
    card: &Value,
    click: &Map<String, Value>,
) -> Result<Made, Failed> {
    let action = text(card, "action");
    if !confirmed(click) {
        return Ok(said(declined(card, click)));
    }
    match action {
        "publish_document" => publish(applying, card).await,
        "approve_designs" => approve(applying, card).await,
        _ => link(applying, card, action == "link_design").await,
    }
}

fn declined(card: &Value, click: &Map<String, Value>) -> &'static str {
    let generating = card["designs"]
        .as_array()
        .is_some_and(|all| all.iter().any(|design| design["generating"] == true));
    match text(card, "action") {
        "link_design" if click.get("otherSection") == Some(&Value::Bool(true)) => {
            "Quiero elegir otra sección."
        }
        "link_design" => "No, no lo asocies.",
        "unlink_design" => "No, dejalo asociado.",
        "publish_document" if generating => "Prefiero esperar a que termine la generación.",
        "publish_document" => "No, todavía no lo publiques.",
        _ => "No, todavía no apruebes.",
    }
}

async fn link(applying: &mut Applying<'_>, card: &Value, linking: bool) -> Result<Made, Failed> {
    let design = own(applying, text(card, "designId"))
        .await
        .map_err(nothing)?
        .ok_or_else(|| conflict("that design is no longer part of this conversation"))?;
    let doc_id = text(card, "docId");
    let document = document(applying, doc_id).await?.row.id;
    if !linking && design.document != Some(document) {
        return Err(conflict(format!(
            "ese diseño ya no está asociado a {doc_id}"
        )));
    }
    let id = design.id.to_string();
    let mut body = json!({ "docId": if linking { json!(doc_id) } else { Value::Null } });
    if linking && card["sectionAnchor"].is_string() {
        body["sectionAnchor"] = card["sectionAnchor"].clone();
    }
    let params = [("design_id", id.as_str())];
    let refused = "No se pudo cambiar la asociación del diseño.";
    route(applying, Route::Link, &params, &body, refused).await?;
    Ok(said(if linking {
        format!("Confirmé: se asoció el diseño {id}.")
    } else {
        format!("Confirmé: se desasoció el diseño {id}.")
    }))
}

async fn document(applying: &Applying<'_>, doc_id: &str) -> Result<Doc, Failed> {
    Doc::find(applying.state.clone(), applying.access.clone(), doc_id)
        .await
        .map_err(nothing)
}

/// Whether what the card listed is still what would be fixed. It refuses before anything is touched; the
/// transaction that pins compares it again, with the designs locked.
async fn unchanged(
    applying: &Applying<'_>,
    document: Uuid,
    card: &Value,
    exact: bool,
) -> Result<Expected, Failed> {
    let expected = Expected::of_card(card, exact);
    let (pool, org) = (applying.state.pool(), &applying.access.org_id);
    let system = pins::pinned_design_system(pool, org, applying.project)
        .await
        .map_err(|error| nothing(crate::error::ApiError::internal(error.to_string())))?;
    let mut tx = applying.state.tenant(org).await.map_err(nothing)?;
    let now = pins::pinnable(&mut tx, applying.project, document, None)
        .await
        .map_err(nothing)?;
    let fixable: Vec<(Uuid, i32)> = now
        .iter()
        .filter_map(|design| Some((design.id, design.revision?)))
        .collect();
    let same = expected.designs.iter().all(|shown| fixable.contains(shown));
    if !same
        || (exact && fixable.len() != expected.designs.len())
        || pins::system_stamp(system.as_ref()) != expected.stamp
    {
        return Err(conflict(DESIGNS_CHANGED));
    }
    Ok(expected)
}

async fn publish(applying: &mut Applying<'_>, card: &Value) -> Result<Made, Failed> {
    let doc_id = text(card, "docId");
    let doc = document(applying, doc_id).await?;
    let stale = || {
        conflict(format!(
            "{doc_id} cambió desde que se armó la tarjeta: pedí publicar de nuevo."
        ))
    };
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(nothing)?;
    let latest: Option<(String, String, i32, bool)> = sqlx::query_as(
        "SELECT v.id::text, v.content_hash, v.version_no, EXISTS (SELECT 1 FROM doc_updates u \
         WHERE u.document_id = v.document_id AND u.actor_kind IS DISTINCT FROM 'system' \
         AND u.received_at > v.created_at) \
         FROM document_versions v WHERE v.document_id = $1 ORDER BY v.version_no DESC LIMIT 1",
    )
    .bind(doc.row.id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(nothing)?;
    drop(tx);
    let (version, hash, number, typed) = latest.ok_or_else(stale)?;
    if version != text(card, "versionId") || hash != text(card, "contentHash") {
        return Err(stale());
    }
    // Typing by hand makes no version: what is on screen is compared too.
    if typed && versions::content_hash(&doc).await.map_err(nothing)? != hash {
        return Err(stale());
    }
    let expected = unchanged(applying, doc.row.id, card, true).await?;
    if doc.row.workflow_state == "draft" {
        let mut tx = applying
            .state
            .tenant(&applying.access.org_id)
            .await
            .map_err(nothing)?;
        let asked = crate::store::documents::transition(
            &mut tx,
            applying.project,
            doc_id,
            "draft",
            "in_review",
        )
        .await
        .map_err(nothing)?;
        tx.commit().await.map_err(nothing)?;
        if asked {
            applying
                .audit("document.review_requested", doc_id, json!({}))
                .await;
        }
    } else if doc.row.workflow_state != "in_review" {
        return Err(conflict(format!(
            "{doc_id} is not in_review (currently {})",
            doc.row.workflow_state
        )));
    }
    let published = crate::writes::publish_construir(
        applying.state.clone(),
        applying.access.clone(),
        applying.parts.clone(),
        doc_id,
        &version,
        &hash,
        &expected,
    )
    .await
    .map_err(Failed::NothingMade)?;
    let fixed = published["designs"].as_array().map_or(0, |designs| {
        designs
            .iter()
            .filter(|design| !design["revision"].is_null())
            .count()
    });
    let noun = if fixed == 1 {
        "diseño fijado"
    } else {
        "diseños fijados"
    };
    Ok(said(format!(
        "Confirmé: se publicó {doc_id} versión {number} con {fixed} {noun}."
    )))
}

async fn approve(applying: &mut Applying<'_>, card: &Value) -> Result<Made, Failed> {
    let doc_id = text(card, "docId");
    let doc = document(applying, doc_id).await?;
    let expected = unchanged(applying, doc.row.id, card, false).await?;
    let shown: Vec<i32> = expected
        .designs
        .iter()
        .map(|(_, revision)| *revision)
        .collect();
    let parts = applying.parts.clone();
    let params = [("doc_id", doc_id)];
    // All of them in one transaction, or none.
    crate::design::routes::invoke(
        applying.state,
        applying.access,
        parts,
        Route::Approve,
        &params,
        &json!({}),
        Some(expected),
    )
    .await
    .map_err(nothing)?
    .ok_or_else(|| conflict(DESIGNS_CHANGED))?;
    let mut tx = applying
        .state
        .tenant(&applying.access.org_id)
        .await
        .map_err(Failed::Made)?;
    let number: i32 = sqlx::query_scalar(
        "SELECT v.version_no FROM documents d \
         JOIN document_versions v ON v.id = d.published_version_id WHERE d.id = $1",
    )
    .bind(doc.row.id)
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| Failed::Made(error.into()))?;
    let what = match shown.as_slice() {
        [only] => format!("la versión {only}"),
        many => format!("{} versiones", many.len()),
    };
    Ok(said(format!(
        "Confirmé: se aprobó {what} sobre {doc_id} versión {number}."
    )))
}
