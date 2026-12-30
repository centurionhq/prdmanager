//! Publishing a document in review (`api/documents-publish.ts` and `documents/publish.ts`). One whose
//! publication pins designs is left to Node unless the designs are served here (`PRDM_GATEWAY_DESIGN`).
//!
//! Like Node, it writes the published content and leaves the live editor's document as it is: the
//! fields it changes are the server's, which that document does not hold.

use serde_json::{json, Map, Value};

use super::{conflict, invalid, not_found, work_orders, Call, Stop};
use crate::{
    design::pins,
    engine::{self, EngineTx},
    error::ApiError,
    permissions::Action,
    rules::{
        frontmatter_document::{parse_document, ParsedDoc},
        frontmatter_hash::sha256_hex,
        validate::{validate_document, Mode, ValidateDocumentInput, ValidationContext},
        validate_issue::Severity,
        workorders::published_status,
    },
    store::{code_state, documents},
};

pub(super) async fn publish(call: &Call) -> Result<Value, Stop> {
    call.require(Action::Publish)?;
    let body = call.body()?;
    let text = |key| {
        body.get(key)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
    };
    let (Some(version_id), Some(content_hash)) = (text("versionId"), text("contentHash")) else {
        return Err(invalid("invalid body"));
    };
    let designs_here = call.state.settings().design;
    publish_version(call, version_id, content_hash, None, designs_here).await
}

/// Publishes the version a person was shown; with `expected`, only if the designs listed to them are
/// still the ones it pins.
#[allow(clippy::too_many_lines)] // one publication, in the order it is checked and written
pub(super) async fn publish_version(
    call: &Call,
    version_id: &str,
    content_hash: &str,
    expected: Option<&pins::Expected>,
    designs_here: bool,
) -> Result<Value, Stop> {
    let user = call.access.user_id.clone();
    let doc_id = call.id.as_str();
    // Read before the transaction, which holds its connection.
    let system = if designs_here {
        let (pool, org) = (call.state.pool(), &call.access.org_id);
        pins::pinned_design_system(pool, org, call.project)
            .await
            .map_err(|error| ApiError::internal(error.to_string()))?
    } else {
        None
    };

    let mut tx = call.begin().await?;
    let project = tx.project().clone();
    let row = documents::find(tx.conn(), project.id, doc_id)
        .await?
        .ok_or_else(not_found)?;
    if row.workflow_state != "in_review" {
        let state = &row.workflow_state;
        return Err(conflict(format!(
            "{doc_id} is not in_review (currently {state})"
        )));
    }
    let latest = documents::latest_version(tx.conn(), row.id)
        .await?
        .ok_or_else(|| conflict(format!("{doc_id} has no version to publish")))?;
    if latest.id.to_string() != version_id || latest.content_hash != content_hash {
        return Err(conflict(format!(
            "{doc_id} has a newer version than the one being published; reload and try again"
        )));
    }
    let pinning = pins::PINNED_KINDS.contains(&row.kind.as_str());
    if pinning && !designs_here {
        let designs: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM design_projects WHERE project_id = $1 AND document_id = $2)",
        )
        .bind(project.id)
        .bind(row.id)
        .fetch_one(tx.conn())
        .await?;
        if designs {
            return Err(Stop::Node);
        }
    }
    let blueprint = matches!(row.kind.as_str(), "SDD" | "ADR");
    if blueprint
        && work_orders::needs_node_for_work_orders(tx.conn(), project.id, call.state.live_docs())
            .await?
    {
        return Err(Stop::Node);
    }

    let content = validated(&mut tx, &row, &latest.rendered_markdown, content_hash).await?;
    let published = parse(&content, &row.source_path).map_err(|error| {
        conflict(format!(
            "cannot publish {doc_id}: rendered content is invalid ({error})"
        ))
    })?;
    let hash = sha256_hex(&content);
    let (version, _) = documents::add_version(
        tx.conn(),
        documents::NewVersion {
            document: row.id,
            reason: "published",
            rendered_markdown: &content,
            frontmatter: &published.frontmatter,
            content_hash: &hash,
            contributors: std::slice::from_ref(&user),
            created_by: Some(&user),
        },
    )
    .await?;
    documents::set_content(tx.conn(), row.id, &content, &hash, version).await?;
    documents::transition(tx.conn(), project.id, doc_id, "in_review", "published").await?;
    let mut pinned = Vec::new();
    if pinning && designs_here {
        let asked = pins::Pinning {
            org: &call.access.org_id,
            project: project.id,
            document: row.id,
            version,
            system: system.as_ref(),
            user: &user,
            only: None,
            expected,
        };
        pinned = pins::pin_document(tx.conn(), &asked)
            .await?
            .ok_or_else(|| Stop::Refuse(ApiError::conflict(crate::design::DESIGNS_CHANGED)))?;
    }
    code_state::mark_graph_dirty(tx.conn(), project.id).await?;
    // The MCP audits the tool once the work orders are counted.
    if call.mcp.is_none() {
        let mut metadata = json!({ "versionId": latest.id, "contentHash": hash });
        let fixed: Vec<Value> = pinned
            .iter()
            .filter_map(|design| {
                let revision = design.revision?;
                Some(json!({ "designId": design.id, "revision": revision }))
            })
            .collect();
        if !pinned.is_empty() {
            metadata["designs"] = fixed.into();
        }
        if expected.is_some() {
            metadata["via"] = "construir".into();
        }
        call.audit(tx.conn(), "document.published", doc_id, metadata)
            .await?;
    }
    let updated = documents::find(tx.conn(), project.id, doc_id)
        .await?
        .ok_or_else(not_found)?;
    let mut answer = json!({ "document": summary(&updated) });
    if !pinned.is_empty() {
        answer["designs"] = pinned.iter().map(pins::pinned_view).collect();
    }
    call.commit(tx).await?;

    if blueprint {
        // Published already: a failure here is reported, never forwarded.
        answer["workOrders"] = match generate_after(call, doc_id).await {
            Ok(created) => json!({ "generated": true, "created": created }),
            Err(error) => json!({ "generated": false, "created": 0, "error": error }),
        };
    }
    Ok(answer)
}

async fn generate_after(call: &Call, blueprint: &str) -> Result<usize, String> {
    let failed = || "work orders were not generated; retry with generate-work-orders".to_owned();
    let mut tx = call.begin().await.map_err(|_| failed())?;
    let (generation, _) = work_orders::generate(&mut tx, blueprint)
        .await
        .map_err(|error| error.to_string())?;
    call.commit(tx).await.map_err(|_| failed())?;
    Ok(generation.created.len())
}

fn parse(content: &str, path: &str) -> Result<ParsedDoc, String> {
    match parse_document(content, path) {
        Some(Ok(doc)) => Ok(doc),
        Some(Err(failure)) => Err(failure.error),
        None => Err("no frontmatter".to_owned()),
    }
}

/// `validateForPublish`: the content to publish, with the status publishing gives it.
async fn validated(
    tx: &mut EngineTx,
    row: &documents::Document,
    draft: &str,
    content_hash: &str,
) -> Result<String, Stop> {
    let doc_id = &row.doc_id;
    let draft = parse(draft, &row.source_path).map_err(|error| {
        conflict(format!(
            "cannot publish {doc_id}: content is not valid ({error})"
        ))
    })?;
    let mut fields: Map<String, Value> = draft
        .frontmatter
        .iter()
        .filter(|(key, _)| !matches!(key.as_str(), "id" | "type" | "title"))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let status = published_status(&row.kind, fields.get("status"));
    fields.insert("status".to_owned(), status);
    let project = tx.project().clone();
    let scan = engine::scan(tx.conn(), &project).await?;
    let outcome = validate_document(
        &ValidateDocumentInput {
            kind: row.kind.clone(),
            title: draft.node.title.clone(),
            fields: Some(fields),
            body: draft.node.body.clone(),
            id: row.doc_id.clone(),
            mode: Mode::Publish,
            base_hash: Some(content_hash.to_owned()),
            current_raw_hash: Some(content_hash.to_owned()),
        },
        &ValidationContext {
            docs: &scan.docs,
            ids: &scan.ids,
            grandfathered: &project.grandfathered,
        },
    )
    .map_err(|error| conflict(error.clone()))?;
    let errors: Vec<&str> = outcome
        .issues
        .iter()
        .filter(|i| i.severity == Severity::Error)
        .map(|i| i.message.as_str())
        .collect();
    if !errors.is_empty() {
        return Err(conflict(format!(
            "cannot publish {doc_id}: {}",
            errors.join("; ")
        )));
    }
    Ok(outcome.rendered)
}

/// `toDocumentSummaryPayload`.
fn summary(document: &documents::Document) -> Value {
    json!({
        "id": document.id,
        "docId": document.doc_id,
        "kind": document.kind,
        "title": document.title,
        "origin": document.origin,
        "workflowState": document.workflow_state,
        "sourcePath": document.source_path,
        "updatedAt": code_state::iso(document.updated_at),
        "publishedVersionId": document.published_version_id,
        "publishedRaw": document.published_raw,
        "publishedContentHash": document.published_content_hash,
    })
}
