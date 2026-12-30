//! Who may open which document (`document-name.ts`, `authorize-document.ts`).

use std::{future::Future, str::FromStr};

use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    error::ApiError,
    permissions::{can, Action, ProjectRole},
    store::tenant,
};

/// `<project uuid>:<document uuid>`, the name a client asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DocumentName {
    pub project: Uuid,
    pub document: Uuid,
}

impl FromStr for DocumentName {
    type Err = ();

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        // Only the hyphenated form: `parse_str` takes others too.
        let uuid = |text: &str| {
            (text.len() == 36)
                .then(|| Uuid::try_parse(text).ok())
                .flatten()
                .ok_or(())
        };
        let (project, document) = name.split_once(':').ok_or(())?;
        Ok(Self {
            project: uuid(project)?,
            document: uuid(document)?,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    ReadWrite,
    ReadOnly,
}

/// A document someone was let into.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Grant {
    pub org_id: String,
    pub name: DocumentName,
    pub access: Access,
}

pub trait Permissions: Send + Sync + 'static {
    /// `None` when the user may not see the document, or it does not exist: the two look alike.
    fn grant(
        &self,
        user_id: &str,
        name: DocumentName,
    ) -> impl Future<Output = Result<Option<Grant>, ApiError>> + Send;
}

/// The permissions of the database, the ones `authorize-document.ts` reads.
#[derive(Debug, Clone)]
pub struct PgPermissions {
    pool: PgPool,
}

impl PgPermissions {
    /// `pool` must connect as `prdm_app`, so that row level security applies.
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

impl Permissions for PgPermissions {
    async fn grant(&self, user_id: &str, name: DocumentName) -> Result<Option<Grant>, ApiError> {
        let org: Option<(String, Uuid)> =
            sqlx::query_as("SELECT org_id, project_id FROM resolve_document($1)")
                .bind(name.document)
                .fetch_optional(&self.pool)
                .await?;
        let Some((org_id, project)) = org else {
            return Ok(None);
        };
        if project != name.project {
            return Ok(None);
        }
        // Dropping the transaction rolls it back, and `app.org_id` goes with it.
        let mut tx = tenant(&self.pool, &org_id).await?;
        let row: Option<(String, Option<String>, String, String)> = sqlx::query_as(
            r#"SELECT m."role", pm.role::text, d.origin::text, d.workflow_state::text
               FROM "member" m
               JOIN documents d ON d.id = $3 AND d.project_id = $4 AND d.org_id = $1
               LEFT JOIN project_members pm
                 ON pm.project_id = d.project_id AND pm.org_id = d.org_id AND pm.user_id = m."userId"
               WHERE m."organizationId" = $1 AND m."userId" = $2"#,
        )
        .bind(&org_id)
        .bind(user_id)
        .bind(name.document)
        .bind(name.project)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((org_role, project_role, origin, state)) = row else {
            return Ok(None);
        };
        // Owners and admins of the organization are admins of all its projects.
        let role = if matches!(org_role.as_str(), "owner" | "admin") {
            Some(ProjectRole::Admin)
        } else {
            project_role.as_deref().and_then(ProjectRole::parse)
        };
        let Some(role) = role.filter(|role| can(*role, Action::View)) else {
            return Ok(None);
        };
        let frozen = origin == "generated" || state == "archived";
        let access = if frozen || !can(role, Action::EditDocument) {
            Access::ReadOnly
        } else {
            Access::ReadWrite
        };
        Ok(Some(Grant {
            org_id,
            name,
            access,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_document_name_is_two_hyphenated_uuids() {
        let uuid = "00000000-0000-4000-8000-000000000001";
        assert!(format!("{uuid}:{uuid}").parse::<DocumentName>().is_ok());
        let simple = uuid.replace('-', "");
        for bad in [
            "",
            uuid,
            "a:b",
            &format!("{uuid}:{uuid}:{uuid}"),
            &format!("{uuid}:{simple}"),
        ] {
            assert!(bad.parse::<DocumentName>().is_err(), "{bad}");
        }
    }
}
