//! The approved version of a design (SDD-168): `design/pins.ts`, `design/approval.ts` and the pins of
//! `design-repository.ts`.

use prdm_design_html::system::{tokens_to_css, SystemDocument};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::{systems, DesignError, FileMeta};

/// `(id, tokens.css)` of every design system the server ships.
const SHIPPED_TOKENS: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/shipped_tokens.rs"));
/// The one a project that has not chosen designs with.
const DEFAULT_SYSTEM: &str = "centurion";
/// The kinds whose publication approves their designs; an SDD or ADR pins nothing.
pub(crate) const PINNED_KINDS: [&str; 4] = ["MRD", "BC", "PRD", "FR"];

/// The design system a project's designs are seen with, with the CSS of its tokens as they are.
#[derive(Debug, Clone)]
pub struct PinnedSystem {
    pub id: String,
    /// `None` for one the server ships.
    pub version: Option<i32>,
    pub tokens_css: String,
}

/// # Errors
/// If the database fails or a stored document is not one.
pub async fn pinned_design_system(
    pool: &PgPool,
    org: &str,
    project: Uuid,
) -> Result<Option<PinnedSystem>, DesignError> {
    let chosen = systems::active_id(pool, org, project).await?;
    let chosen = chosen.as_deref();
    let shipped = |id: &str| SHIPPED_TOKENS.iter().find(|(known, _)| *known == id);
    let fallback = chosen.and_then(shipped).or_else(|| shipped(DEFAULT_SYSTEM));
    if let Some(chosen) = chosen.filter(|id| shipped(id).is_none()) {
        if let Ok(id) = Uuid::parse_str(chosen) {
            let found = systems::find(pool, org, project, id).await?;
            if let Some(version) = found.and_then(|system| system.approved_version) {
                let document = systems::document(pool, org, project, id, version).await?;
                if let Some(document) = document {
                    let document: SystemDocument = serde_json::from_value(document)
                        .map_err(|error| sqlx::Error::Decode(Box::new(error)))?;
                    return Ok(Some(PinnedSystem {
                        id: chosen.to_owned(),
                        version: Some(version),
                        tokens_css: tokens_to_css(&document.tokens),
                    }));
                }
            }
        }
    }
    Ok(fallback.map(|(id, css)| PinnedSystem {
        id: (*id).to_owned(),
        version: None,
        tokens_css: (*css).to_owned(),
    }))
}

/// The last revision that no generation still running wrote, and whether one is.
///
/// # Errors
/// If the database fails.
pub(crate) async fn finished_revision(
    conn: &mut PgConnection,
    design: Uuid,
    current: i32,
) -> sqlx::Result<(Option<i32>, bool)> {
    let generating: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_jobs WHERE design_id = $1 AND kind = 'design' \
         AND status = 'running' AND started_at IS NOT NULL)",
    )
    .bind(design)
    .fetch_one(&mut *conn)
    .await?;
    if !generating {
        return Ok((Some(current).filter(|revision| *revision != 0), false));
    }
    // Compared in the database, where the two times keep their microseconds.
    let before: Option<i32> = sqlx::query_scalar(
        "SELECT max(number) FROM design_revisions WHERE design_id = $1 AND created_at < \
         (SELECT min(j.started_at) FROM agent_jobs j WHERE j.design_id = $1 AND j.kind = 'design' \
          AND j.status = 'running')",
    )
    .bind(design)
    .fetch_one(&mut *conn)
    .await?;
    Ok((before, true))
}

/// A design of a document, as approving would take it.
#[derive(Debug, Clone)]
pub(crate) struct Pinnable {
    pub id: Uuid,
    pub title: String,
    pub section_anchor: Option<String>,
    pub revision: Option<i32>,
    pub generating: bool,
}

/// Every design of the document, or only `only`, oldest first.
pub(crate) async fn pinnable(
    conn: &mut PgConnection,
    project: Uuid,
    document: Uuid,
    only: Option<Uuid>,
) -> sqlx::Result<Vec<Pinnable>> {
    let designs: Vec<(Uuid, String, Option<String>, i32)> = sqlx::query_as(
        "SELECT id, title, section_anchor, revision FROM design_projects \
         WHERE project_id = $1 AND document_id = $2 AND ($3::uuid IS NULL OR id = $3) \
         ORDER BY created_at, id",
    )
    .bind(project)
    .bind(document)
    .bind(only)
    .fetch_all(&mut *conn)
    .await?;
    let mut found = Vec::with_capacity(designs.len());
    for (id, title, section_anchor, current) in designs {
        let (revision, generating) = finished_revision(&mut *conn, id, current).await?;
        found.push(Pinnable {
            id,
            title,
            section_anchor,
            revision,
            generating,
        });
    }
    Ok(found)
}

/// The files of a revision.
pub(crate) async fn revision_files(
    conn: &mut PgConnection,
    design: Uuid,
    number: i32,
) -> sqlx::Result<Option<Vec<FileMeta>>> {
    let files: Option<sqlx::types::Json<Vec<FileMeta>>> = sqlx::query_scalar(
        "SELECT files FROM design_revisions WHERE design_id = $1 AND number = $2",
    )
    .bind(design)
    .bind(number)
    .fetch_optional(conn)
    .await?;
    Ok(files.map(|files| files.0))
}

/// One pin of a design, as an approval left it.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(crate) struct PinRecord {
    pub revision: i32,
    pub design_system_id: Option<String>,
    pub design_system_version: Option<i32>,
    pub tokens_css: String,
    pub pinned_at: chrono::DateTime<chrono::Utc>,
}

const PIN_COLUMNS: &str =
    "p.revision, p.design_system_id, p.design_system_version, p.tokens_css, p.pinned_at";

/// The newest pin of a design within the published version of the document it illustrates now.
pub(crate) async fn ruling_pin(
    conn: &mut PgConnection,
    design: Uuid,
) -> sqlx::Result<Option<PinRecord>> {
    sqlx::query_as(&format!(
        "SELECT {PIN_COLUMNS} FROM design_pins p \
         JOIN design_projects d ON d.id = p.design_id AND d.document_id = p.document_id \
         JOIN documents dc ON dc.id = p.document_id AND dc.published_version_id = p.document_version_id \
         WHERE p.design_id = $1 ORDER BY p.seq DESC LIMIT 1"
    ))
    .bind(design)
    .fetch_optional(conn)
    .await
}

/// The newest pin of one revision.
pub(crate) async fn pin_of_revision(
    conn: &mut PgConnection,
    design: Uuid,
    revision: i32,
) -> sqlx::Result<Option<PinRecord>> {
    sqlx::query_as(&format!(
        "SELECT {PIN_COLUMNS} FROM design_pins p \
         WHERE p.design_id = $1 AND p.revision = $2 ORDER BY p.seq DESC LIMIT 1"
    ))
    .bind(design)
    .bind(revision)
    .fetch_optional(conn)
    .await
}

/// The name of the design system, shipped or of the project.
pub(crate) async fn system_name(conn: &mut PgConnection, id: &str) -> sqlx::Result<Option<String>> {
    if let Some(name) = crate::designs::shipped_system_name(id) {
        return Ok(Some(name.to_owned()));
    }
    sqlx::query_scalar("SELECT name FROM design_systems WHERE id::text = $1")
        .bind(id)
        .fetch_optional(conn)
        .await
}

/// What publishing the document would approve: its designs, and the titles of those with nothing
/// finished to fix.
pub(crate) async fn publication_preview(
    conn: &mut PgConnection,
    project: Uuid,
    document: Uuid,
    system: Option<&str>,
) -> sqlx::Result<(Vec<serde_json::Value>, Vec<String>)> {
    let name = match system {
        Some(id) => system_name(&mut *conn, id).await?,
        None => None,
    };
    let (mut designs, mut skipped) = (Vec::new(), Vec::new());
    for design in pinnable(&mut *conn, project, document, None).await? {
        let Some(revision) = design.revision else {
            skipped.push(design.title);
            continue;
        };
        let files = revision_files(&mut *conn, design.id, revision).await?;
        let screens = files
            .unwrap_or_default()
            .iter()
            .filter(|file| is_screen(&file.path))
            .count();
        designs.push(serde_json::json!({
            "designId": design.id, "title": design.title, "revision": revision,
            "generating": design.generating, "screens": screens,
            "sectionAnchor": design.section_anchor, "designSystem": name,
        }));
    }
    Ok((designs, skipped))
}

/// What is counted and compared as a screen.
pub(crate) fn is_screen(path: &str) -> bool {
    let extension = path.rsplit_once('.').map(|(_, extension)| extension);
    matches!(extension, Some("html" | "svg"))
}
