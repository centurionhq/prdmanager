//! A person's draft (`POST .../documents` of `api/documents.ts`).

use chrono::Utc;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{invalid, not_committed, Call, Stop};
use crate::{
    documents::detail_of,
    error::ApiError,
    permissions::Action,
    rules::{
        frontmatter_edit::set_frontmatter_fields,
        frontmatter_hash::sha256_hex,
        frontmatter_ids::{kind_of_id, slugify, today_iso},
        validate_data::RULES,
    },
    store::{counters, documents},
};

/// The kinds that can be born with `justified_by`.
const JUSTIFIABLE: [&str; 4] = ["MRD", "PRD", "FR", "BC"];

/// `DEFAULT_FOLDERS`: a new draft goes there whatever the project's settings say, as in Node.
fn folder(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "MRD" => "docs/mrd",
        "PRD" => "docs/prd",
        "FR" => "docs/fr",
        "BC" => "docs/business-case",
        "SDD" => "docs/sdd",
        "ADR" => "docs/adr",
        "FB" => "docs/feedback",
        "ART" => "docs/artifacts",
        _ => return None,
    })
}

/// `MRD-001`: a kind, a dash and 3 to 9 digits.
pub(super) fn is_doc_id(id: &str) -> bool {
    kind_of_id(id).is_some()
        && id.split_once('-').is_some_and(|(_, digits)| {
            (3..=9).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
        })
}

struct Input {
    kind: String,
    title: String,
    justified_by: Option<Vec<String>>,
}

/// `createDocumentInputSchema`; `None` for what it refuses. Which kinds may have `fields` comes after.
fn input(body: &Map<String, Value>) -> Option<Input> {
    let kind = body.get("kind")?.as_str()?;
    folder(kind)?;
    let title = body.get("title")?.as_str()?;
    if !(1..=300).contains(&title.encode_utf16().count()) {
        return None;
    }
    let justified_by = match body.get("fields") {
        None => None,
        Some(fields) => {
            let fields = fields.as_object().filter(|fields| fields.len() == 1)?;
            let ids = fields.get("justified_by")?.as_array()?;
            let ids: Vec<String> = ids
                .iter()
                .map(|id| id.as_str().filter(|id| is_doc_id(id)).map(str::to_owned))
                .collect::<Option<_>>()?;
            if !(1..=20).contains(&ids.len()) {
                return None;
            }
            Some(ids)
        }
    };
    Some(Input {
        kind: kind.to_owned(),
        title: title.to_owned(),
        justified_by,
    })
}

/// A new draft of a person, with its first version (`createDraft`); answers its id.
pub(super) async fn draft(
    conn: &mut PgConnection,
    call: &Call,
    kind: &str,
    title: &str,
    justified_by: Option<Vec<String>>,
) -> Result<String, Stop> {
    for id in justified_by.iter().flatten() {
        if documents::find(conn, call.project, id).await?.is_none() {
            let message = format!("{id} does not exist in this project");
            return Err(Stop::Refuse(ApiError::not_found_because(message)));
        }
    }
    let mut seeded = Map::new();
    if let Some(ids) = justified_by {
        seeded.insert("justified_by".to_owned(), ids.into());
    }
    let user = call.access.user_id.as_str();
    seeded_draft(conn, call.project, user, kind, title, seeded, None).await
}

/// A draft born with `fields` in its frontmatter and `appendix` after the body of its template.
pub(super) async fn seeded_draft(
    conn: &mut PgConnection,
    project: Uuid,
    user: &str,
    kind: &str,
    title: &str,
    mut fields: Map<String, Value>,
    appendix: Option<&str>,
) -> Result<String, Stop> {
    let (Some(template), Some(folder)) = (RULES.templates.get(kind), folder(kind)) else {
        return Err(invalid("invalid body"));
    };
    let doc_id = counters::next_doc_id(conn, project, kind).await?;

    for (key, value) in [
        ("id", doc_id.as_str()),
        ("type", kind),
        ("title", title),
        ("status", "draft"),
        ("created_at", today_iso(Utc::now()).as_str()),
    ] {
        fields.insert(key.to_owned(), value.into());
    }
    let mut content = set_frontmatter_fields(template, &fields)
        .map_err(|error| Stop::Refuse(ApiError::internal(error)))?;
    if let Some(appendix) = appendix {
        content = format!("{}\n\n{appendix}\n", content.trim_end());
    }
    let hash = sha256_hex(&content);
    let path = format!("{folder}/{doc_id}-{}.md", slugify(title));
    let row = documents::insert(
        conn,
        documents::NewDocument {
            project,
            doc_id: &doc_id,
            kind,
            title,
            source_path: &path,
            origin: "collab",
            workflow_state: "draft",
            published: None,
            created_by: Some(user),
        },
    )
    .await?;
    documents::add_version(
        conn,
        documents::NewVersion {
            document: row,
            reason: "manual",
            rendered_markdown: &content,
            frontmatter: &Map::new(),
            content_hash: &hash,
            contributors: &[user.to_owned()],
            created_by: Some(user),
        },
    )
    .await?;
    Ok(doc_id)
}

pub(super) async fn create(call: &Call) -> Result<Value, Stop> {
    call.require(Action::EditDocument)?;
    let Input {
        kind,
        title,
        justified_by,
    } = input(&call.body()?).ok_or_else(|| invalid("invalid body"))?;
    if justified_by.is_some() && !JUSTIFIABLE.contains(&kind.as_str()) {
        return Err(invalid(format!(
            "{kind} cannot be created with justified_by"
        )));
    }
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let doc_id = draft(&mut tx, call, &kind, &title, justified_by).await?;
    let metadata = serde_json::json!({ "kind": kind });
    call.audit(&mut tx, "document.created", &doc_id, metadata)
        .await?;
    let answer = detail_of(&mut tx, &call.access, &doc_id).await?;
    tx.commit().await.map_err(not_committed)?;
    Ok(answer)
}
