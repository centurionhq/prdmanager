//! What still blocks publishing (`construir/requirements.ts`): the publication validation, run over the
//! live working copy rendered exactly as a version of it would be.

use axum::{
    extract::{Path, State},
    Json,
};
use serde_json::{json, Map, Value};

use super::{conversation, document, require_construir, Params};
use crate::{
    auth::ProjectAccess,
    derived,
    error::ApiError,
    livedoc::{versions, Doc},
    rules::{
        frontmatter_document::parse_document,
        validate::{validate_document, Mode, ValidateDocumentInput, ValidationContext},
        validate_issue::Severity,
        workorders::published_status,
    },
    state::AppState,
    store::documents,
};

pub(super) async fn get(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path(params): Params,
) -> Result<Json<Value>, ApiError> {
    require_construir(&access)?;
    let conversation = conversation(&state, &access, &params).await?;
    let id = conversation.document_id.ok_or_else(ApiError::not_found)?;
    let doc = document(&state, &access, id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(Json(json!({ "requirements": check(&doc).await? })))
}

/// The document as a version of it would read right now, and the hash of its latest version.
pub(super) async fn current(doc: &Doc) -> Result<Option<(String, String)>, ApiError> {
    let mut tx = doc.state.tenant(&doc.access.org_id).await?;
    let latest = documents::latest_version(&mut tx, doc.row.id).await?;
    drop(tx);
    let hash = latest
        .as_ref()
        .map_or_default(|version| version.content_hash.clone());
    if doc.has_history().await? {
        let (markdown, ..) = versions::rendered(doc).await?;
        return Ok(Some((markdown, hash)));
    }
    Ok(latest.map(|version| (version.rendered_markdown, hash)))
}

pub(super) async fn check(doc: &Doc) -> Result<Value, ApiError> {
    let answer = |issues: Vec<Value>| {
        let publishable = !issues.iter().any(|issue| issue["severity"] == "error");
        json!({ "docId": doc.row.doc_id, "publishable": publishable, "issues": issues })
    };
    if doc.row.kind == "WO" {
        return Err(ApiError::internal(
            "work orders are generated, not published",
        ));
    }
    let Some((markdown, content_hash)) = current(doc).await? else {
        return Err(ApiError::internal("this document has no content yet"));
    };
    let parsed = match parse_document(&markdown, &doc.row.source_path) {
        Some(Ok(parsed)) => parsed,
        found => {
            let message = found
                .and_then(Result::err)
                .map_or_else(|| "no frontmatter".to_owned(), |error| error.error);
            return Ok(answer(vec![
                json!({ "severity": "error", "code": "invalid_content", "message": message }),
            ]));
        }
    };
    let mut fields: Map<String, Value> = parsed
        .frontmatter
        .iter()
        .filter(|(key, _)| !matches!(key.as_str(), "id" | "type" | "title"))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let status = published_status(&doc.row.kind, fields.get("status"));
    fields.insert("status".to_owned(), status);

    let project = derived::project(&doc.state, &doc.access.org_id, &doc.access.project_id).await?;
    let _permit = derived::permit().await?;
    let scan = derived::scan(&doc.state, &project).await?;
    let outcome = validate_document(
        &ValidateDocumentInput {
            kind: doc.row.kind.clone(),
            title: parsed.node.title.clone(),
            fields: Some(fields),
            body: parsed.node.body.clone(),
            id: doc.row.doc_id.clone(),
            mode: Mode::Publish,
            base_hash: Some(content_hash.clone()),
            current_raw_hash: Some(content_hash),
        },
        &ValidationContext {
            docs: &scan.docs,
            ids: &scan.ids,
            grandfathered: &project.grandfathered,
        },
    )
    .map_err(ApiError::internal)?;
    let issues = outcome
        .issues
        .iter()
        .map(|issue| {
            let severity = if issue.severity == Severity::Error {
                "error"
            } else {
                "warning"
            };
            let mut said =
                json!({ "severity": severity, "code": issue.code, "message": issue.message });
            if let Some(field) = issue.field.as_ref().filter(|field| !field.is_empty()) {
                said["field"] = json!(field);
            }
            said
        })
        .collect();
    Ok(answer(issues))
}
