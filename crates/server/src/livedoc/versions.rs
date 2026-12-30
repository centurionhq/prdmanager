//! The state and the versions of a document (`api/documents.ts`, `documents-versions.ts`,
//! `documents-blame.ts`, `collab/versions.ts`, `collab/restore.ts`).

use axum::{body::Bytes, extract::State, Json};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::types::Json as Jsonb;

use super::{detached, live, object, param, Doc, Origin, Params};
use crate::{
    auth::ProjectAccess,
    documents::{iso, parse_int},
    error::ApiError,
    permissions::Action,
    rules::{
        frontmatter_document::parse_document, frontmatter_hash::sha256_hex,
        frontmatter_render::render_document, scan::scan_contents,
    },
    state::AppState,
    store::documents,
};

/// A version as the routes answer it.
#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
#[allow(clippy::struct_field_names)] // the names of the wire
pub(crate) struct Version {
    pub(crate) id: String,
    pub(super) version_no: i32,
    label: Option<String>,
    reason: String,
    rendered_markdown: String,
    frontmatter: Value,
    pub(crate) content_hash: String,
    contributors: Vec<String>,
    #[serde(serialize_with = "iso")]
    created_at: DateTime<Utc>,
}

/// The working copy rendered as a version of it would be, and what `prdm-collab` captured of it.
pub(crate) async fn rendered(doc: &Doc) -> Result<(String, Map<String, Value>, Value), ApiError> {
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let latest = documents::latest_version(&mut tx, doc.row.id).await?;
    drop(tx);
    // The order of the fields of the latest version is the one they were written in.
    let order: Vec<String> = latest
        .and_then(|latest| parse_document(&latest.rendered_markdown, &doc.row.source_path)?.ok())
        .map_or_default(|parsed| parsed.frontmatter.keys().cloned().collect());
    let captured = doc.ask(json!({"op": "capture", "order": order})).await?;
    let text = |key: &str| captured[key].as_str().unwrap_or_default();
    let mut held = captured["fields"].as_object().cloned().unwrap_or_default();
    let title = held
        .get("title")
        .and_then(Value::as_str)
        .filter(|title| !title.is_empty())
        .unwrap_or(&doc.row.title)
        .to_owned();
    let mut fields = Map::from_iter([
        ("id".to_owned(), Value::from(doc.row.doc_id.as_str())),
        ("type".to_owned(), Value::from(doc.row.kind.as_str())),
        ("title".to_owned(), Value::from(title)),
    ]);
    for key in ["id", "type", "title"] {
        held.shift_remove(key);
    }
    fields.extend(held);
    let markdown = render_document(&fields, text("body")).map_err(ApiError::internal)?;
    Ok((markdown, fields, captured))
}

/// `captureDocumentVersion`: the live document as its next version. `None` when it was never written to.
/// The hash a version captured now would have.
pub(crate) async fn content_hash(doc: &Doc) -> Result<String, ApiError> {
    let (markdown, _, _) = rendered(doc).await?;
    Ok(sha256_hex(&markdown))
}

pub(crate) async fn capture(
    doc: &Doc,
    reason: &str,
    label: Option<&str>,
) -> Result<Option<Version>, ApiError> {
    if !doc.has_history().await? {
        return Ok(None);
    }
    let (markdown, fields, captured) = rendered(doc).await?;
    let text = |key: &str| captured[key].as_str().unwrap_or_default();
    let snapshot =
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, text("snapshot"))
            .map_err(ApiError::internal)?;

    let user = doc.access.user_id.as_str();
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    // Who wrote since the previous version, in the milliseconds Node compares.
    let writers: Vec<String> = sqlx::query_scalar(
        "SELECT coalesce(user_id, on_behalf_of) FROM doc_updates \
         WHERE document_id = $1 AND coalesce(user_id, on_behalf_of) IS NOT NULL \
           AND date_trunc('milliseconds', received_at) > coalesce( \
             (SELECT date_trunc('milliseconds', created_at) FROM document_versions \
              WHERE document_id = $1 ORDER BY version_no DESC LIMIT 1), 'epoch') \
         ORDER BY seq",
    )
    .bind(doc.row.id)
    .fetch_all(&mut *tx)
    .await?;
    let mut contributors: Vec<String> = Vec::new();
    for writer in writers {
        if !contributors.contains(&writer) {
            contributors.push(writer);
        }
    }
    if contributors.is_empty() {
        contributors.push(user.to_owned());
    }
    let version = sqlx::query_as(
        "INSERT INTO document_versions (org_id, document_id, version_no, label, reason, yjs_state, \
         rendered_markdown, frontmatter, content_hash, contributors, created_by) \
         SELECT $1, $2, coalesce(max(version_no), 0) + 1, $3, $4::document_version_reason, $5, $6, \
         $7, $8, $9, $10 FROM document_versions WHERE document_id = $2 \
         RETURNING id::text AS id, version_no, label, reason::text AS reason, rendered_markdown, \
         frontmatter, content_hash, contributors, created_at",
    )
    .bind(&doc.access.org_id)
    .bind(doc.row.id)
    .bind(label)
    .bind(reason)
    .bind(snapshot)
    .bind(&markdown)
    .bind(Jsonb(&fields))
    .bind(sha256_hex(&markdown))
    .bind(&contributors)
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(version))
}

/// `toSummary` of `api/documents.ts`.
async fn summary(doc: &Doc) -> Result<Value, ApiError> {
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let row = documents::find(&mut tx, doc.project, &doc.row.doc_id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(json!({"document": {
        "id": row.id,
        "docId": row.doc_id,
        "kind": row.kind,
        "title": row.title,
        "origin": row.origin,
        "workflowState": row.workflow_state,
        "sourcePath": row.source_path,
        "updatedAt": row.updated_at.to_rfc3339_opts(SecondsFormat::Millis, true),
    }}))
}

pub(super) async fn request_review(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
    origin: Origin,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::RequestReview)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    detached(async move {
        let (project, id) = (doc.project, doc.row.doc_id.clone());
        let mut tx = doc.state.tenant(&doc.access.org_id).await?;
        if !documents::transition(&mut tx, project, &id, "draft", "in_review").await? {
            let current = &doc.row.workflow_state;
            return Err(ApiError::conflict(format!(
                "{id} is not a draft (currently {current})"
            )));
        }
        tx.commit().await?;
        // A version that cannot be captured does not undo the transition.
        if let Err(error) = capture(&doc, "review_request", None).await {
            tracing::warn!(
                message = error.message(),
                "no version of the review request"
            );
        }
        let mut tx = doc.state.tenant(&doc.access.org_id).await?;
        doc.audit(&mut tx, origin, "document.review_requested", json!({}))
            .await?;
        tx.commit().await?;
        summary(&doc).await.map(Json)
    })
    .await
}

pub(super) async fn archive(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
    origin: Origin,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::Archive)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    detached(async move {
        let id = doc.row.doc_id.clone();
        let current = doc.row.workflow_state.clone();
        let not_published =
            || ApiError::conflict(format!("{id} is not published (currently {current})"));
        if doc.row.workflow_state != "published" {
            return Err(not_published());
        }
        let mut tx = doc.state.tenant(&doc.access.org_id).await?;
        let published: Vec<(String, String)> = sqlx::query_as(
            "SELECT source_path, published_raw FROM documents \
             WHERE project_id = $1 AND workflow_state = 'published' AND doc_id <> $2 \
               AND published_raw IS NOT NULL",
        )
        .bind(doc.project)
        .bind(&id)
        .fetch_all(&mut *tx)
        .await?;
        let scan = scan_contents(
            published
                .iter()
                .map(|(path, raw)| (path.as_str(), raw.as_str())),
        );
        let linkers: Vec<&str> = scan
            .docs
            .iter()
            .filter(|other| other.edges.iter().any(|edge| edge.to == id))
            .map(|other| other.node.id.as_str())
            .collect();
        if !linkers.is_empty() {
            return Err(ApiError::conflict(format!(
                "cannot archive {id}: still linked from {}",
                linkers.join(", ")
            )));
        }
        if !documents::transition(&mut tx, doc.project, &id, "published", "archived").await? {
            return Err(not_published());
        }
        doc.audit(&mut tx, origin, "document.archived", json!({}))
            .await?;
        tx.commit().await?;
        // An archived document is read only: its sockets are closed rather than downgraded.
        live(&doc.state)?.close_document(doc.row.id);
        summary(&doc).await.map(Json)
    })
    .await
}

pub(super) async fn create(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::EditDocument)?;
    let label = object(&body)?
        .get("label")
        .and_then(Value::as_str)
        .filter(|label| (1..=200).contains(&label.encode_utf16().count()))
        .ok_or_else(|| ApiError::validation("invalid body"))?
        .to_owned();
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    detached(async move {
        let version = capture(&doc, "manual", Some(&label))
            .await?
            .ok_or_else(|| {
                ApiError::conflict(format!(
                    "{} has no live collab content yet to save a version of",
                    doc.row.doc_id
                ))
            })?;
        Ok(Json(json!({ "version": version })))
    })
    .await
}

pub(super) async fn restore(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::RestoreVersion)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    let version_no = parse_int(param(&params, "version_no"))
        .ok_or_else(|| ApiError::validation("versionNo must be an integer"))?;
    // Nothing writes into an archived or generated document, a restore included.
    if doc.row.origin == "generated" || doc.row.workflow_state == "archived" {
        return Err(ApiError::conflict(format!(
            "{} is archived or generated: no version can be restored into it",
            doc.row.doc_id
        )));
    }
    detached(async move {
        let mut tx = doc.state.tenant(&doc.access.org_id).await?;
        let snapshot: Option<Option<Vec<u8>>> = sqlx::query_scalar(
            "SELECT yjs_state FROM document_versions \
             WHERE document_id = $1 AND version_no = $2::bigint",
        )
        .bind(doc.row.id)
        .bind(version_no)
        .fetch_optional(&mut *tx)
        .await?;
        drop(tx);
        let snapshot = snapshot.ok_or_else(ApiError::not_found)?.ok_or_else(|| {
            ApiError::conflict(format!(
                "version {version_no} has no captured Y.Doc snapshot to restore from"
            ))
        })?;
        let snapshot = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, snapshot);
        doc.ask(json!({"op": "restore", "snapshot": snapshot, "userId": doc.access.user_id}))
            .await?;
        let version = capture(&doc, "restore", None)
            .await?
            .ok_or_else(|| ApiError::internal("a restored document with no history"))?;
        Ok(Json(json!({ "version": version })))
    })
    .await
}

pub(super) async fn blame(
    State(state): State<AppState>,
    access: ProjectAccess,
    params: Params,
) -> Result<Json<Value>, ApiError> {
    access.require(Action::View)?;
    let doc = Doc::find(state, access, param(&params, "doc_id")).await?;
    if !doc.has_history().await? {
        return Ok(Json(
            json!({"lines": [{"line": 0, "attribution": null}], "fields": {}}),
        ));
    }
    Ok(Json(doc.ask(json!({"op": "blame"})).await?))
}
