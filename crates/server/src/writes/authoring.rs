//! The authoring tools of the remote MCP (`tools-remote-authoring.ts`).

use serde_json::{json, Map, Value};

use super::{documents, not_committed, publish, Call, Stop};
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

/// `AUTHORABLE_KINDS`.
const KINDS: [&str; 8] = ["MRD", "PRD", "FR", "BC", "SDD", "ADR", "ART", "FB"];
const MAX_BODY: usize = 50_000;

/// A string of `min` to `max` UTF-16 units, or nothing.
fn optional<'a>(
    body: &'a Map<String, Value>,
    name: &str,
    min: usize,
    max: usize,
) -> Result<Option<&'a str>, Stop> {
    let fits = |text: &&str| (min..=max).contains(&text.encode_utf16().count());
    body.get(name)
        .map(|value| value.as_str().filter(fits).ok_or(Stop::Node))
        .transpose()
}

/// The fields a draft can be seeded with here: strings, booleans, integers and lists of strings.
/// Anything else is written as JavaScript would, which is Node's.
fn draft_fields(body: &Map<String, Value>) -> Result<Option<Map<String, Value>>, Stop> {
    let Some(fields) = body.get("fields") else {
        return Ok(None);
    };
    let plain = |value: &Value| match value {
        Value::String(_) | Value::Bool(_) => true,
        Value::Number(number) => number.is_i64(),
        Value::Array(items) => items.iter().all(Value::is_string),
        _ => false,
    };
    let fields = fields
        .as_object()
        .filter(|fields| fields.values().all(plain))
        .ok_or(Stop::Node)?;
    Ok(Some(fields.clone()))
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
        .filter(|row| matches!(row.workflow_state.as_str(), "draft" | "in_review"))
        .ok_or(Stop::Node)?;
    let latest = store::latest_version(conn, row.id)
        .await?
        .ok_or(Stop::Node)?;
    if let Some(title) = title {
        fields.insert("title".to_owned(), title.into());
    }
    let mut content = latest.rendered_markdown;
    if !fields.is_empty() {
        content = set_frontmatter_fields(&content, &fields).map_err(|_| Stop::Node)?;
    }
    if let Some(body) = body {
        let block = js_regex(r"^---\n(?s:.)*?\n---\n?");
        let found = block.find(&content).ok_or(Stop::Node)?;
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
    let kind = args
        .get("kind")
        .and_then(Value::as_str)
        .filter(|kind| KINDS.contains(kind))
        .ok_or(Stop::Node)?;
    let title = optional(&args, "title", 1, 300)?.ok_or(Stop::Node)?;
    let fields = draft_fields(&args)?;
    let body = optional(&args, "body", 0, MAX_BODY)?;

    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let doc_id = documents::draft(&mut tx, call, kind, title, None).await?;
    if !store::transition(&mut tx, call.project, &doc_id, "draft", "in_review").await? {
        return Err(Stop::Node);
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
            .ok_or(Stop::Node)?;
        let latest = store::latest_version(&mut tx, row.id)
            .await?
            .ok_or(Stop::Node)?;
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
    let fields = draft_fields(&args)?.unwrap_or_default();
    let body = optional(&args, "body", 0, MAX_BODY)?;
    let title = optional(&args, "title", 1, 300)?;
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
    let patterns = |name: &str| -> Result<Option<Vec<String>>, Stop> {
        args.get(name)
            .map(|value| {
                serde_json::from_value::<Vec<String>>(value.clone()).map_err(|_| Stop::Node)
            })
            .transpose()
    };
    let additions = patterns("expectedSuggestion")?.ok_or(Stop::Node)?;
    let removals = patterns("expectedRemovals")?.unwrap_or_default();
    let reason = args
        .get("reason")
        .and_then(Value::as_str)
        .map(js_trim)
        .ok_or(Stop::Node)?;
    let entries = call.tool_entries(
        &call.id,
        json!({ "added": additions, "removed": removals, "reason": reason }),
    )?;
    let expected = sync::Expected::new(additions, removals, reason).ok_or(Stop::Node)?;
    let paths = sync::sync_impacts_paths(&call.state, &call.access, &call.id, &expected, entries)
        .await
        .map_err(Stop::Failed)?
        .ok_or(Stop::Node)?;
    Ok(json!({ "impactsPaths": paths }))
}
