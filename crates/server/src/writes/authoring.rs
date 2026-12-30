//! The authoring tools of the remote MCP (`tools-remote-authoring.ts`).

use serde_json::{json, Map, Value};

use super::{conflict, documents, not_committed, not_found, publish, Call, Stop};
use crate::{
    permissions::Action,
    rules::{
        frontmatter_document::parse_document,
        frontmatter_edit::set_frontmatter_fields,
        frontmatter_hash::{js_regex, sha256_hex},
        frontmatter_js::js_trim,
    },
    store::{documents as store, StoreError},
    sync,
};

/// The tool's schema already judged the arguments.
fn text<'a>(body: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    body.get(name).and_then(Value::as_str)
}

/// Any JSON value: it is written to the frontmatter as `JSON.stringify` does.
fn draft_fields(body: &Map<String, Value>) -> Option<Map<String, Value>> {
    body.get("fields").and_then(Value::as_object).cloned()
}

/// Writes the next version of a draft or a document in review, as `saveDraftVersion`; answers it.
async fn save(
    conn: &mut sqlx::PgConnection,
    call: &Call,
    doc_id: &str,
    mut fields: Map<String, Value>,
    body: Option<&str>,
    title: Option<&str>,
) -> Result<Value, Stop> {
    let row = store::find(conn, call.project, doc_id)
        .await?
        .ok_or_else(not_found)?;
    if !matches!(row.workflow_state.as_str(), "draft" | "in_review") {
        let state = &row.workflow_state;
        return Err(conflict(format!(
            "{doc_id} is not editable (currently {state})"
        )));
    }
    let latest = store::latest_version(conn, row.id)
        .await?
        .ok_or_else(|| conflict(format!("{doc_id} has no version to update")))?;
    if let Some(title) = title {
        fields.insert("title".to_owned(), title.into());
    }
    let mut content = latest.rendered_markdown;
    if !fields.is_empty() {
        content = set_frontmatter_fields(&content, &fields).map_err(conflict)?;
    }
    if let Some(body) = body {
        let block = js_regex(r"^---\n(?s:.)*?\n---\n?");
        let found = block
            .find(&content)
            .ok_or_else(|| conflict("document has no frontmatter block"))?;
        content = format!("{}\n{}\n", found.as_str(), js_trim(body));
    }
    let hash = sha256_hex(&content);
    // A snapshot for display: a draft that does not parse yet has none.
    let frontmatter = match parse_document(&content, &row.source_path) {
        Some(Ok(doc)) => doc.frontmatter,
        _ => Map::new(),
    };
    let user = call.access.user_id.as_str();
    let (version, number) = store::add_version(
        conn,
        store::NewVersion {
            document: row.id,
            reason: "engine_write",
            rendered_markdown: &content,
            frontmatter: &frontmatter,
            content_hash: &hash,
            contributors: &[user.to_owned()],
            created_by: Some(user),
        },
    )
    .await?;
    Ok(answer(&row, &row.workflow_state, version, number, &hash))
}

fn answer(
    row: &store::Document,
    state: &str,
    version: uuid::Uuid,
    number: i32,
    hash: &str,
) -> Value {
    json!({
        "document": {
            "docId": row.doc_id, "kind": row.kind, "title": row.title,
            "workflowState": state, "sourcePath": row.source_path,
        },
        "latestVersion": { "id": version, "versionNo": number, "contentHash": hash },
    })
}

/// `create_document`: a draft, submitted for review and seeded with what came.
pub(super) async fn create(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let args = call.body()?;
    let kind = text(&args, "kind").unwrap_or_default();
    let title = text(&args, "title").unwrap_or_default();
    let fields = draft_fields(&args);
    let body = text(&args, "body");

    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let doc_id = documents::draft(&mut tx, call, kind, title, None).await?;
    let failed = || {
        conflict(format!(
            "failed to submit {doc_id} for review immediately after creating it"
        ))
    };
    if !store::transition(&mut tx, call.project, &doc_id, "draft", "in_review").await? {
        return Err(failed());
    }
    let seeded = fields.is_some() || body.is_some_and(|body| !body.is_empty());
    let result = if seeded {
        save(
            &mut tx,
            call,
            &doc_id,
            fields.unwrap_or_default(),
            body,
            None,
        )
        .await?
    } else {
        let row = store::find(&mut tx, call.project, &doc_id)
            .await?
            .ok_or_else(failed)?;
        let latest = store::latest_version(&mut tx, row.id)
            .await?
            .ok_or_else(failed)?;
        let state = &row.workflow_state;
        answer(
            &row,
            state,
            latest.id,
            latest.version_no,
            &latest.content_hash,
        )
    };
    let metadata = json!({ "kind": kind });
    call.audit(&mut tx, "mcp.create_document", &doc_id, metadata)
        .await?;
    tx.commit().await.map_err(not_committed)?;
    Ok(result)
}

/// `update_document`: the next version of a draft or a document in review.
pub(super) async fn update(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let args = call.body()?;
    let fields = draft_fields(&args).unwrap_or_default();
    let (body, title) = (text(&args, "body"), text(&args, "title"));
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let result = save(&mut tx, call, &call.id, fields, body, title).await?;
    call.audit(&mut tx, "mcp.update_document", &call.id, json!({}))
        .await?;
    tx.commit().await.map_err(not_committed)?;
    Ok(result)
}

/// `publish_document`: the publication of the app, answered and audited as the tool does.
pub(super) async fn publish_document(call: &Call) -> Result<Value, Stop> {
    let mut published = publish::publish(call).await?;
    let full = published["document"].take();
    published["document"] = json!({
        "docId": full["docId"], "kind": full["kind"], "title": full["title"],
        "workflowState": full["workflowState"], "sourcePath": full["sourcePath"],
    });
    // The tool names a pinned design by its id only, without the title the app shows.
    let designs = published.get_mut("designs").and_then(Value::as_array_mut);
    for design in designs.into_iter().flatten() {
        if let Some(design) = design.as_object_mut() {
            design.remove("title");
        }
    }
    // Published already: a failure to audit it is logged, never forwarded.
    let created = published["workOrders"]["created"].as_u64().unwrap_or(0);
    let audited: Result<(), StoreError> = async {
        let mut tx = crate::store::tenant(call.state.pool(), &call.access.org_id).await?;
        let metadata = json!({ "workOrdersGenerated": created });
        call.audit_tool(&mut tx, &call.id, metadata).await?;
        Ok(tx.commit().await?)
    }
    .await;
    if let Err(error) = audited {
        tracing::error!(%error, "a publication by MCP was not audited");
    }
    Ok(published)
}

/// `sync_impacts_paths`: the write of the app's route, with the audit of the tool in it.
pub(super) async fn sync_impacts_paths(call: &Call) -> Result<Value, Stop> {
    call.require(Action::SyncImpactsPaths)?;
    let args = call.body()?;
    let patterns = |name: &str| -> Vec<String> {
        let value = args.get(name).cloned().unwrap_or_default();
        serde_json::from_value(value).unwrap_or_default()
    };
    let additions = patterns("expectedSuggestion");
    let removals = patterns("expectedRemovals");
    let reason = js_trim(text(&args, "reason").unwrap_or_default());
    let entries = call.tool_entries(
        &call.id,
        json!({ "added": additions, "removed": removals, "reason": reason }),
    )?;
    let expected = sync::Expected::new(additions, removals, reason)
        .ok_or_else(|| conflict("invalid arguments"))?;
    let synced = sync::sync_impacts_paths(&call.state, &call.access, &call.id, &expected, entries)
        .await
        .map_err(Stop::Failed)?;
    match synced {
        sync::Synced::Applied(paths) => Ok(json!({ "impactsPaths": paths })),
        sync::Synced::Refused(code, message) => Err(Stop::Code(code, message)),
        sync::Synced::Node => Err(Stop::Node),
    }
}
