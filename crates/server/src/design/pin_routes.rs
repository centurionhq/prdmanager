//! `.../documents/{docId}/design-pins` and `.../designs/{designId}/document` (`api/designs.ts`).

use serde_json::{json, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    pins::{self, PINNED_KINDS},
    requests,
    routes::{ok, Answer, Call, Stop},
};
use crate::{designs::design_dto, error::ApiError, permissions::Action};

fn invalid() -> ApiError {
    ApiError::validation("invalid request")
}

fn project(call: &Call) -> Result<Uuid, Stop> {
    Ok(Uuid::parse_str(&call.access.project_id).map_err(ApiError::internal)?)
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
    .ok_or_else(|| ApiError::not_found().into())
}

/// Links a design to the document it illustrates, or takes it off.
pub(super) async fn link(call: &Call) -> Result<Answer, Stop> {
    let design = call.design(Action::EditDocument).await?;
    let body = call.body()?;
    let body = requests::object(&body, &["docId"], &["sectionAnchor"]).ok_or_else(invalid)?;
    let doc_id = match &body["docId"] {
        Value::Null => None,
        value => Some(
            value
                .as_str()
                .filter(|id| requests::is_document_id(id))
                .ok_or_else(invalid)?,
        ),
    };
    let anchor = match body.get("sectionAnchor") {
        None | Some(Value::Null) => None,
        Some(value) => Some(requests::text(value, 0, 200).ok_or_else(invalid)?),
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
    call.audit(&mut tx, action, design.id, json!({ "docId": named }))
        .await?;
    let id = design.id.to_string();
    let dto = design_dto(&mut tx, &call.access, &id)
        .await?
        .ok_or_else(ApiError::not_found)?;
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
        let system = system.as_ref().map(|system| system.id.as_str());
        (designs, skipped) =
            pins::publication_preview(&mut tx, project(call)?, found.id, system).await?;
    }
    ok(json!({ "designs": designs, "skipped": skipped }))
}

/// Approves what the designs of a published document look like now.
pub(super) async fn approve(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::Publish)?;
    let body = match call.body()? {
        Value::Null => json!({}),
        body => body,
    };
    let body = requests::object(&body, &[], &["designId"]).ok_or_else(invalid)?;
    let only = match body.get("designId") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|id| crate::designs::is_uuid(id))
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or_else(invalid)?,
        ),
    };
    let project = project(call)?;
    let org = &call.access.org_id;
    let system = pins::pinned_design_system(call.state.pool(), org, project).await?;
    let doc_id = call.param("doc_id");
    let mut tx = call.state.tenant(org).await?;
    // Locked: a publication of the same document waits for this, and this for it.
    let found = document(call, &mut tx, doc_id, true).await?;
    let refused = |message: String| Stop::from(ApiError::conflict(message));
    let kind = &found.kind;
    if !PINNED_KINDS.contains(&kind.as_str()) {
        return Err(refused(format!(
            "the designs of a {kind} are not approved with it"
        )));
    }
    if let Some(design) = only {
        let of_document: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM design_projects WHERE id = $1 AND document_id = $2)",
        )
        .bind(design)
        .bind(found.id)
        .fetch_one(&mut *tx)
        .await?;
        if !of_document {
            return Err(ApiError::not_found().into());
        }
    }
    let Some(version) = found.version.filter(|_| found.state == "published") else {
        return Err(refused(format!(
            "{doc_id} is not published: publishing it approves its designs"
        )));
    };
    let pinning = pins::Pinning {
        org,
        project,
        document: found.id,
        version,
        system: system.as_ref(),
        user: &call.access.user_id,
        only,
        expected: call.expected.as_ref(),
    };
    let changed = "Los diseños cambiaron desde que se armó la tarjeta: pedilo de nuevo.";
    let designs = pins::pin_document(&mut tx, &pinning)
        .await?
        .ok_or_else(|| refused(changed.to_owned()))?;
    if designs.iter().all(|design| design.revision.is_none()) {
        return Err(refused(format!(
            "{doc_id} has no design with something finished to approve"
        )));
    }
    for design in &designs {
        if let Some(revision) = design.revision {
            let metadata = json!({ "docId": doc_id, "revision": revision });
            call.audit(&mut tx, "design.version_approved", design.id, metadata)
                .await?;
        }
    }
    let approved: Vec<Value> = designs.iter().map(pins::pinned_view).collect();
    tx.commit().await?;
    ok(json!({ "designs": approved }))
}
