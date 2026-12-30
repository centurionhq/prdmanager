//! For a turn that writes an SDD or ADR: the approved screens of what it architects, as an index the
//! model can cite from (`approvedScreensFor`).

use serde_json::Value;

use crate::{
    auth::ProjectAccess, design::context_index, error::ApiError,
    rules::frontmatter_document::parse_document, state::AppState,
};

const INTRO: &str = "## Approved screens of what this document architects\nIn each task that builds interface, cite the screen it builds as `Pantalla: <design>/<path>`, with the title of the design (or its id) and the path listed below. Cite only screens listed here.";

/// The index for the latest version of the conversation's document; `None` when it is not a blueprint
/// or what it architects has no approved screen.
pub(in crate::agent::construir) async fn screens(
    state: &AppState,
    access: &ProjectAccess,
    doc_id: &str,
) -> Result<Option<String>, ApiError> {
    let mut tx = state.tenant(&access.org_id).await?;
    let found: Option<(String, String)> = sqlx::query_as(
        "SELECT v.rendered_markdown, d.source_path FROM documents d \
         JOIN document_versions v ON v.document_id = d.id \
         WHERE d.project_id = $1::uuid AND d.doc_id = $2 AND d.kind::text IN ('SDD', 'ADR') \
         ORDER BY v.version_no DESC LIMIT 1",
    )
    .bind(&access.project_id)
    .bind(doc_id)
    .fetch_optional(&mut *tx)
    .await?;
    drop(tx);
    let Some((markdown, path)) = found else {
        return Ok(None);
    };
    let architects: Vec<String> = match parse_document(&markdown, &path) {
        Some(Ok(doc)) => doc
            .frontmatter
            .get("architects")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|id| id.as_str().map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    };
    context_index::render(state, access, &architects, &markdown, INTRO, true).await
}
