//! `.../documents/{docId}/design-pins` and `.../designs/{designId}/document` (`api/designs.ts`).

use std::net::SocketAddr;

use axum::{extract::ConnectInfo, http::header};
use serde_json::{json, Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    pins::{self, PINNED_KINDS},
    requests,
    routes::{ok, Answer, Call, Stop},
};
use crate::{
    designs::{design_dto, shipped_system_name},
    error::ApiError,
    forwarded,
    permissions::Action,
    store::audit,
};

fn project(call: &Call) -> Result<Uuid, Stop> {
    Ok(Uuid::parse_str(&call.access.project_id).map_err(ApiError::internal)?)
}

/// One audit entry of the person who asked, in the transaction of what it records.
async fn record(
    call: &Call,
    conn: &mut PgConnection,
    action: &str,
    target: Uuid,
    metadata: Value,
) -> Result<(), Stop> {
    let peer = call.parts.extensions.get::<ConnectInfo<SocketAddr>>();
    let trust = call.state.trust_proxy();
    let ip = peer.map(|peer| forwarded::client_ip(&call.parts.headers, peer.0.ip(), trust));
    let agent = call.parts.headers.get(header::USER_AGENT);
    let entry = audit::Entry {
        project_id: Some(project(call)?),
        actor_type: "user".into(),
        actor_id: call.access.user_id.clone(),
        action: action.into(),
        target: target.to_string(),
        metadata: metadata.as_object().cloned().unwrap_or_else(Map::new),
        ip: ip.map(|ip| ip.to_string()),
        user_agent: agent.and_then(|v| v.to_str().ok()).map(str::to_owned),
    };
    audit::record(conn, &entry)
        .await
        .map_err(ApiError::internal)?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Document {
    id: Uuid,
    kind: String,
    state: String,
    version: Option<Uuid>,
}

/// A document of the project by its `KIND-NNN`; `lock` for a transaction that pins over it.
async fn document(
    call: &Call,
    conn: &mut PgConnection,
    doc_id: &str,
    lock: bool,
) -> Result<Document, Stop> {
    let lock = if lock { " FOR NO KEY UPDATE" } else { "" };
    sqlx::query_as(&format!(
        "SELECT id, kind::text AS kind, workflow_state::text AS state, published_version_id AS version \
         FROM documents WHERE project_id = $1 AND doc_id = $2{lock}"
    ))
    .bind(project(call)?)
    .bind(doc_id)
    .fetch_optional(conn)
    .await?
    .ok_or(Stop::Node)
}

/// Links a design to the document it illustrates, or takes it off.
pub(super) async fn link(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let body = call.body()?;
    let body = requests::object(&body, &["docId"], &["sectionAnchor"]).ok_or(Stop::Node)?;
    let doc_id = match &body["docId"] {
        Value::Null => None,
        value => Some(
            value
                .as_str()
                .filter(|id| requests::is_document_id(id))
                .ok_or(Stop::Node)?,
        ),
    };
    let anchor = match body.get("sectionAnchor") {
        None | Some(Value::Null) => None,
        Some(value) => Some(requests::text(value, 0, 200).ok_or(Stop::Node)?),
    };
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let found = match doc_id {
        Some(doc_id) => Some(document(call, &mut tx, doc_id, false).await?.id),
        None => None,
    };
    let previous: Option<String> = sqlx::query_scalar(
        "SELECT dc.doc_id FROM design_projects d JOIN documents dc ON dc.id = d.document_id \
         WHERE d.id = $1",
    )
    .bind(design.id)
    .fetch_optional(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE design_projects SET document_id = $2, section_anchor = $3, updated_at = now() \
         WHERE id = $1",
    )
    .bind(design.id)
    .bind(found)
    .bind(found.and(anchor))
    .execute(&mut *tx)
    .await?;
    let action = if found.is_some() {
        "design.document_linked"
    } else {
        "design.document_unlinked"
    };
    let named = doc_id.map(str::to_owned).or(previous);
    record(call, &mut tx, action, design.id, json!({ "docId": named })).await?;
    let id = design.id.to_string();
    let dto = design_dto(&mut tx, &call.access, &id)
        .await?
        .ok_or(Stop::Node)?;
    tx.commit().await?;
    ok(json!({ "design": dto }))
}

/// What publishing the document would approve.
pub(super) async fn preview(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let system =
        pins::pinned_design_system(call.state.pool(), &call.access.org_id, project(call)?).await?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let found = document(call, &mut tx, call.param("doc_id"), false).await?;
    let (mut designs, mut skipped) = (Vec::new(), Vec::new());
    if PINNED_KINDS.contains(&found.kind.as_str()) {
        let name = match &system {
            Some(system) => match shipped_system_name(&system.id) {
                Some(name) => Some(name.to_owned()),
                None => {
                    sqlx::query_scalar("SELECT name FROM design_systems WHERE id::text = $1")
                        .bind(&system.id)
                        .fetch_optional(&mut *tx)
                        .await?
                }
            },
            None => None,
        };
        for design in pins::pinnable(&mut tx, project(call)?, found.id, None).await? {
            let Some(revision) = design.revision else {
                skipped.push(design.title);
                continue;
            };
            let files = pins::revision_files(&mut tx, design.id, revision).await?;
            let screens = files
                .unwrap_or_default()
                .iter()
                .filter(|file| {
                    let extension = file.path.rsplit_once('.').map(|(_, extension)| extension);
                    matches!(extension, Some("html" | "svg"))
                })
                .count();
            designs.push(json!({
                "designId": design.id, "title": design.title, "revision": revision,
                "generating": design.generating, "screens": screens,
                "sectionAnchor": design.section_anchor, "designSystem": name,
            }));
        }
    }
    ok(json!({ "designs": designs, "skipped": skipped }))
}

/// Approves what the designs of a published document look like now.
pub(super) async fn approve(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::Publish)?;
    let body = if call.has_body() {
        call.body()?
    } else {
        json!({})
    };
    let body = requests::object(&body, &[], &["designId"]).ok_or(Stop::Node)?;
    let only = match body.get("designId") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|id| crate::designs::is_uuid(id))
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or(Stop::Node)?,
        ),
    };
    let project = project(call)?;
    let org = &call.access.org_id;
    let system = pins::pinned_design_system(call.state.pool(), org, project).await?;
    let doc_id = call.param("doc_id");
    let mut tx = call.state.tenant(org).await?;
    // Locked: a publication of the same document waits for this, and this for it.
    let found = document(call, &mut tx, doc_id, true).await?;
    let version = found.version.filter(|_| found.state == "published");
    let Some(version) = version.filter(|_| PINNED_KINDS.contains(&found.kind.as_str())) else {
        return Err(Stop::Node);
    };
    let designs = pins::pinnable(&mut tx, project, found.id, only).await?;
    if designs.iter().all(|design| design.revision.is_none()) {
        return Err(Stop::Node);
    }
    let mut approved = Vec::new();
    for design in designs {
        if design.revision.is_none() && !design.generating {
            continue;
        }
        approved.push(json!({
            "designId": design.id, "title": design.title, "revision": design.revision,
            "generating": design.generating,
        }));
        let Some(revision) = design.revision else {
            continue;
        };
        sqlx::query(
            "INSERT INTO design_pins (org_id, project_id, document_id, document_version_id, design_id, \
             revision, section_anchor, design_system_id, design_system_version, tokens_css, pinned_by) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
        )
        .bind(org)
        .bind(project)
        .bind(found.id)
        .bind(version)
        .bind(design.id)
        .bind(revision)
        .bind(&design.section_anchor)
        .bind(system.as_ref().map(|system| &system.id))
        .bind(system.as_ref().and_then(|system| system.version))
        .bind(system.as_ref().map_or("", |system| system.tokens_css.as_str()))
        .bind(&call.access.user_id)
        .execute(&mut *tx)
        .await?;
        let metadata = json!({ "docId": doc_id, "revision": revision });
        record(
            call,
            &mut tx,
            "design.version_approved",
            design.id,
            metadata,
        )
        .await?;
    }
    tx.commit().await?;
    ok(json!({ "designs": approved }))
}
