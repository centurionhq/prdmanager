//! `live-validation.ts`: what a stored document would be told if it were published as it is.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, PoisonError},
};

use serde_json::{Map, Value};
use sqlx::PgPool;
use uuid::Uuid;

use super::permissions::Grant;
use crate::{
    engine::{self, Project},
    rules::{
        scan::ScanResult,
        validate::{validate_document, Mode, ValidateDocumentInput, ValidationContext},
    },
    store::{tenant, StoreError},
};

/// The published documents of each project, read again only when its `graph_version` moves.
#[derive(Debug, Default)]
pub(crate) struct Scans(Mutex<HashMap<Uuid, (i64, Arc<ScanResult>)>>);

impl Scans {
    fn cache(&self) -> std::sync::MutexGuard<'_, HashMap<Uuid, (i64, Arc<ScanResult>)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn clear(&self) {
        self.cache().clear();
    }

    /// The issues of the document whose projection is `fields` and `body`.
    pub(crate) async fn issues(
        &self,
        pool: &PgPool,
        grant: &Grant,
        mut fields: Map<String, Value>,
        body: String,
    ) -> Result<Value, StoreError> {
        let project = Project::load(pool, &grant.org_id, grant.name.project).await?;
        let mut tx = tenant(pool, &grant.org_id).await?;
        let version: i64 = sqlx::query_scalar("SELECT graph_version FROM projects WHERE id = $1")
            .bind(project.id)
            .fetch_one(&mut *tx)
            .await?;
        let cached = self
            .cache()
            .get(&project.id)
            .filter(|(known, _)| *known == version)
            .map(|(_, scan)| scan.clone());
        let scan = if let Some(scan) = cached {
            scan
        } else {
            let scan = Arc::new(engine::scan(&mut tx, &project).await?);
            self.cache().insert(project.id, (version, scan.clone()));
            scan
        };
        let (doc_id, kind): (String, String) =
            sqlx::query_as("SELECT doc_id, kind::text FROM documents WHERE id = $1")
                .bind(grant.name.document)
                .fetch_one(&mut *tx)
                .await?;
        // Creating a draft does not move `graph_version`: the ids are read every time.
        let mut ids: HashSet<String> =
            sqlx::query_scalar("SELECT doc_id FROM documents WHERE project_id = $1")
                .bind(project.id)
                .fetch_all(&mut *tx)
                .await?
                .into_iter()
                .collect();
        ids.extend(scan.ids.iter().cloned());

        let title = fields
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        for key in ["id", "type", "title"] {
            fields.remove(key);
        }
        let outcome = validate_document(
            &ValidateDocumentInput {
                kind,
                title,
                fields: Some(fields),
                body,
                id: doc_id,
                mode: Mode::Edit,
                base_hash: None,
                current_raw_hash: None,
            },
            &ValidationContext {
                docs: &scan.docs,
                ids: &ids.into_iter().collect::<Vec<_>>(),
                grandfathered: &project.grandfathered,
            },
        )
        .map_err(StoreError::Refused)?;
        let mut issues = serde_json::to_value(&outcome.issues)
            .map_err(|error| StoreError::Refused(error.to_string()))?;
        // The shape `live-validation.ts` stores.
        for issue in issues.as_array_mut().into_iter().flatten() {
            if let Some(issue) = issue.as_object_mut() {
                issue.retain(|key, value| {
                    matches!(key.as_str(), "severity" | "code" | "field" | "message")
                        && !value.is_null()
                });
            }
        }
        Ok(issues)
    }
}
