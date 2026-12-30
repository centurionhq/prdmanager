//! The writes of `EngineOps`: documents the server writes itself, published at once.

use serde_json::{Map, Value};
use uuid::Uuid;

use super::{EngineTx, LiveDocSync, DOCS_DIR};
use crate::{
    rules::{
        drift::Commit,
        frontmatter_document::{parse_document, ParsedDoc},
        frontmatter_edit::set_frontmatter_fields,
        frontmatter_hash::sha256_hex,
        validate_data::RULES,
    },
    store::{code_state, counters, documents, StoreError},
};

fn refused<T>(message: String) -> Result<T, StoreError> {
    Err(StoreError::Refused(message))
}

/// A field only the server sets: it is written to the published content even with a working copy.
fn server_managed(key: &str, value: &Value) -> bool {
    RULES.forbidden_static_fields.iter().any(|f| f == key)
        || (key == "status"
            && value
                .as_str()
                .is_some_and(|s| RULES.forbidden_terminal_status.iter().any(|t| t == s)))
}

fn reparse(path: &str, content: &str) -> Result<ParsedDoc, StoreError> {
    match parse_document(content, path) {
        Some(Ok(doc)) => Ok(doc),
        Some(Err(failure)) => refused(format!("update would invalidate {path}: {}", failure.error)),
        None => refused(format!("update would invalidate {path}: frontmatter lost")),
    }
}

impl EngineTx {
    /// Creates a generated document from its whole content.
    ///
    /// # Errors
    /// With Node's message when the path or the content does not hold or the id is taken.
    pub async fn create_document(
        &mut self,
        path: &str,
        content: &str,
    ) -> Result<ParsedDoc, StoreError> {
        // Case matters, as in Node.
        let markdown = path
            .strip_prefix(DOCS_DIR)
            .and_then(|rest| rest.strip_prefix('/'))
            .and_then(|rest| rest.strip_suffix(".md"));
        if markdown.is_none() {
            return refused(format!(
                "documents must be created as .md files under {DOCS_DIR}/"
            ));
        }
        let doc = match parse_document(content, path) {
            Some(Ok(doc)) => doc,
            Some(Err(failure)) => return refused(format!("invalid document: {}", failure.error)),
            None => {
                return refused("document content has no graph frontmatter (id/type)".to_owned())
            }
        };
        let project = self.project().clone();
        let id = doc.id();
        if super::scan(self.conn(), &project)
            .await?
            .ids
            .iter()
            .any(|taken| taken == id)
        {
            return refused(format!("document {id} already exists"));
        }
        let Some(seq) = id.rsplit('-').next().and_then(|n| n.parse::<i32>().ok()) else {
            return refused(format!("cannot derive a sequence number from id {id}"));
        };
        let hash = sha256_hex(content);
        let row = documents::insert(
            self.conn(),
            documents::NewDocument {
                project: project.id,
                doc_id: id,
                kind: doc.kind(),
                title: &doc.node.title,
                source_path: path,
                origin: "generated",
                workflow_state: "published",
                published: Some((content, &hash)),
                created_by: None,
            },
        )
        .await?;
        self.freeze(row, content, &doc).await?;
        counters::seed_at_least(self.conn(), project.id, doc.kind(), seq).await?;
        code_state::mark_graph_dirty(self.conn(), project.id).await?;
        Ok(doc)
    }

    /// The next version of a document, as its published content.
    async fn freeze(
        &mut self,
        document: Uuid,
        content: &str,
        doc: &ParsedDoc,
    ) -> Result<(), StoreError> {
        let hash = sha256_hex(content);
        let (version, _) = documents::add_version(
            self.conn(),
            documents::NewVersion {
                document,
                reason: "engine_write",
                rendered_markdown: content,
                frontmatter: &doc.frontmatter,
                content_hash: &hash,
                contributors: &[],
                created_by: None,
            },
        )
        .await?;
        documents::set_content(self.conn(), document, content, &hash, version).await?;
        Ok(())
    }

    async fn rewrite(
        &mut self,
        document: Uuid,
        content: &str,
        doc: &ParsedDoc,
    ) -> Result<(), StoreError> {
        self.freeze(document, content, doc).await?;
        let project = self.project().id;
        code_state::mark_graph_dirty(self.conn(), project).await?;
        Ok(())
    }

    async fn row(&mut self, id: &str) -> Result<documents::Document, StoreError> {
        let project = self.project().id;
        let row = documents::find(self.conn(), project, id).await?;
        row.ok_or_else(|| StoreError::Refused(format!("document {id} not found")))
    }

    /// Sets frontmatter fields. On a `collab` document only the server-managed ones are written; the
    /// rest wait for its live editor.
    ///
    /// # Errors
    /// With Node's message when the document is not there or the result does not hold.
    pub async fn update_document(
        &mut self,
        id: &str,
        fields: &Map<String, Value>,
    ) -> Result<ParsedDoc, StoreError> {
        let row = self.row(id).await?;
        let collab = row.origin == "collab";
        let (now, later): (Map<_, _>, Map<_, _>) = fields
            .clone()
            .into_iter()
            .partition(|(key, value)| !collab || server_managed(key, value));
        let mut written = None;
        if !collab || !now.is_empty() {
            let Some(raw) = row.published_raw.as_deref() else {
                return refused(format!("document {id} has no published content to update"));
            };
            let content = set_frontmatter_fields(raw, &now).map_err(StoreError::Refused)?;
            let doc = reparse(&row.source_path, &content)?;
            self.rewrite(row.id, &content, &doc).await?;
            if collab {
                self.live_doc_syncs.push(LiveDocSync {
                    document_id: row.id,
                    fields: now,
                });
            }
            written = Some(doc);
        }
        if later.is_empty() {
            if let Some(doc) = written {
                return Ok(doc);
            }
        }
        documents::queue_patch(self.conn(), row.id, &later).await?;
        let current = match row.published_raw {
            Some(raw) => raw,
            None => match documents::latest_version(self.conn(), row.id).await? {
                Some(version) => version.rendered_markdown,
                None => {
                    return refused(format!(
                        "document {id} has no content to reflect in the pending-patch return value"
                    ))
                }
            },
        };
        reparse(&row.source_path, &current)
    }

    /// Replaces the whole content of a document without a working copy.
    ///
    /// # Errors
    /// With Node's message when it has one, or the content does not hold or changes the id.
    pub async fn replace_document(
        &mut self,
        id: &str,
        content: &str,
    ) -> Result<ParsedDoc, StoreError> {
        let row = self.row(id).await?;
        if row.origin == "collab" {
            return refused(format!("cannot replace {id}'s content: it has a working copy (SDD-008 will support this once collab exists)"));
        }
        let path = &row.source_path;
        let doc = match parse_document(content, path) {
            Some(Ok(doc)) => doc,
            failed => {
                let why = failed
                    .and_then(Result::err)
                    .map_or_else(|| "frontmatter lost".to_owned(), |f| f.error);
                return refused(format!("replacement content for {path} is invalid: {why}"));
            }
        };
        if doc.id() != id {
            return refused(format!(
                "replacement content must keep id {id}, got {}",
                doc.id()
            ));
        }
        self.rewrite(row.id, content, &doc).await?;
        Ok(doc)
    }

    /// A commit CI reported, with its trust.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn read_commit(&mut self, sha: &str) -> Result<Option<Commit>, StoreError> {
        let project = self.project().id;
        Ok(code_state::reported_commit(self.conn(), project, sha).await?)
    }
}
