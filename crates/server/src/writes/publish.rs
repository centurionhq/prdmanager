//! Publishing a document in review (`api/documents-publish.ts` and `documents/publish.ts`). One whose
//! publication pins designs is left to Node: the design systems to pin them with are only there.
//!
//! Like Node, it writes the published content and leaves the live editor's document as it is: the
//! fields it changes are the server's, which that document does not hold.

use serde_json::{json, Map, Value};

use super::{work_orders, Call, Stop};
use crate::{
    engine::{self, EngineTx},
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

/// `DESIGN_PINNING_KINDS`.
const PINNING_KINDS: [&str; 4] = ["MRD", "BC", "PRD", "FR"];

pub(super) async fn publish(call: &Call) -> Result<Value, Stop> {
    call.require(Action::Publish)?;
    let body = call.body()?;
    let text = |key| {
        body.get(key)
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
    };
    let (Some(version_id), Some(content_hash)) = (text("versionId"), text("contentHash")) else {
        return Err(Stop::Node);
    };
    let user = call.access.user_id.clone();
    let doc_id = call.id.as_str();

    let mut tx = call.begin().await?;
    let project = tx.project().clone();
    let row = documents::find(tx.conn(), project.id, doc_id)
        .await?
        .filter(|row| row.workflow_state == "in_review")
        .ok_or(Stop::Node)?;
    let latest = documents::latest_version(tx.conn(), row.id)
        .await?
        .filter(|v| v.id.to_string() == version_id && v.content_hash == content_hash)
        .ok_or(Stop::Node)?;
    if PINNING_KINDS.contains(&row.kind.as_str()) {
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
    let published = parse(&content, &row.source_path)?;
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
    code_state::mark_graph_dirty(tx.conn(), project.id).await?;
    // The MCP audits the tool once the work orders are counted.
    if call.mcp.is_none() {
        let metadata = json!({ "versionId": latest.id, "contentHash": hash });
        call.audit(tx.conn(), "document.published", doc_id, metadata)
            .await?;
    }
    let updated = documents::find(tx.conn(), project.id, doc_id)
        .await?
        .ok_or(Stop::Node)?;
    let mut answer = json!({ "document": summary(&updated) });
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

fn parse(content: &str, path: &str) -> Result<ParsedDoc, Stop> {
    match parse_document(content, path) {
        Some(Ok(doc)) => Ok(doc),
        _ => Err(Stop::Node),
    }
}

/// `validateForPublish`: the content to publish, with the status publishing gives it.
async fn validated(
    tx: &mut EngineTx,
    row: &documents::Document,
    draft: &str,
    content_hash: &str,
) -> Result<String, Stop> {
    let draft = parse(draft, &row.source_path)?;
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
    .map_err(|_| Stop::Node)?;
    if outcome.issues.iter().any(|i| i.severity == Severity::Error) {
        return Err(Stop::Node);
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
