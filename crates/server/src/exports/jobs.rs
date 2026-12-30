//! Exports as background jobs (`export/export-job.ts`): asking for one, within the limits of the
//! organization, and running it. The queue, its table and the table of files are Node's.

use std::sync::Arc;

use chrono::{DateTime, NaiveTime, Utc};
use futures_util::{future::BoxFuture, FutureExt};
use prdm_export::{
    export, markdown,
    render::{Draw, RenderError, Renderer},
    Cancel, Error, Exported, Format, MarkdownDesign, MarkdownDocument, Request, Viewport,
};
use serde::{Deserialize, Serialize};
use sqlx::{types::Json, PgPool};
use uuid::Uuid;

use crate::{
    design::source::{self, Source},
    jobs::{Handler, Job, JobContext, JobError, JobKind, JobsError, Limit, NewJob, Queue},
    permissions::{can, Action, ProjectRole},
    store::tenant,
};

const PER_ORG_PER_DAY: i64 = 100;
const MAX_QUEUED_PER_ORG: i64 = 5;
/// A recording takes minutes of a browser: far fewer of them, counted apart.
const VIDEOS_PER_ORG_PER_DAY: i64 = 10;
const MAX_QUEUED_VIDEOS_PER_ORG: i64 = 2;
const TTL_SECONDS: f64 = 24.0 * 60.0 * 60.0;
/// What an organization keeps of files at once.
const MAX_BYTES_PER_ORG: i64 = 200 * 1024 * 1024;

/// Every format, in the order the capabilities are listed.
pub(super) const FORMATS: [&str; 9] = [
    "html", "zip", "markdown", "png", "pdf", "pptx", "react", "handoff", "webm",
];

/// What is asked (`exportRequestSchema`), as it is kept in the job.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ExportRequest {
    pub format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub viewport: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screen: Option<String>,
}

/// `isDesignPath` of the contracts.
fn is_design_path(path: &str) -> bool {
    let segment = |part: &str| {
        part.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    let parts: Vec<&str> = path.split('/').collect();
    path.len() <= crate::design::limits::MAX_PATH_LENGTH
        && parts.len() <= crate::design::limits::MAX_PATH_DEPTH
        && parts.iter().all(|part| segment(part))
        && ["html", "css", "svg", "md", "json", "txt"]
            .iter()
            .any(|end| path.ends_with(&format!(".{end}")))
}

impl ExportRequest {
    /// `None` for anything the schema refuses.
    pub(super) fn parse(value: &serde_json::Value) -> Option<Self> {
        // An optional field of zod takes no `null`.
        if value.as_object()?.values().any(serde_json::Value::is_null) {
            return None;
        }
        let request: Self = serde_json::from_value(value.clone()).ok()?;
        let format = request.format.as_str();
        let viewport = request.viewport.as_deref().is_none_or(|viewport| {
            format == "png" && ["desktop", "tablet", "mobile"].contains(&viewport)
        });
        let screen = request.screen.as_deref().is_none_or(|screen| {
            ["html", "png", "react", "webm"].contains(&format) && is_design_path(screen)
        });
        (FORMATS.contains(&format) && viewport && screen).then_some(request)
    }
}

pub(super) enum Refused {
    Busy,
    QueueFull(&'static str),
    DailyLimit(&'static str),
    Database(sqlx::Error),
}

/// The person asks; the job does the work. A design takes one export at a time, and a video is
/// recorded once.
pub(super) async fn enqueue(
    pool: &PgPool,
    org: &str,
    design: Uuid,
    request: &ExportRequest,
    user: &str,
) -> Result<Job, Refused> {
    let video = request.format == "webm";
    let limit = Limit {
        since: Utc::now().date_naive().and_time(NaiveTime::MIN).and_utc(),
        max: if video {
            VIDEOS_PER_ORG_PER_DAY
        } else {
            PER_ORG_PER_DAY
        },
        one_active_per_design: true,
        max_queued: Some(if video {
            MAX_QUEUED_VIDEOS_PER_ORG
        } else {
            MAX_QUEUED_PER_ORG
        }),
        request_format: video.then_some("webm"),
        except_format: (!video).then_some("webm"),
    };
    let job = NewJob {
        kind: JobKind::Export,
        max_attempts: if video { 1 } else { 3 },
        ..NewJob::new(
            design,
            serde_json::to_value(request).unwrap_or_default(),
            user,
        )
    };
    match Queue::new(pool.clone(), org).create(&job, &limit).await {
        Ok(Some(job)) => Ok(job),
        Ok(None) => Err(Refused::DailyLimit(if video {
            "this organization has used its daily videos"
        } else {
            "this organization has used its daily exports"
        })),
        Err(JobsError::DesignBusy) => Err(Refused::Busy),
        Err(JobsError::QueueFull) => Err(Refused::QueueFull(if video {
            "this organization already has as many videos waiting as it may"
        } else {
            "this organization already has as many exports waiting as it may"
        })),
        Err(JobsError::Database(error)) => Err(Refused::Database(error)),
    }
}

/// A file of a job, without its content.
#[derive(Debug, Clone, sqlx::FromRow)]
pub(super) struct FileMeta {
    pub job_id: Uuid,
    pub file_name: String,
    pub bytes: i32,
    pub notes: Json<Vec<String>>,
    pub expires_at: DateTime<Utc>,
}

/// `false` when the organization would keep more than its cap. Replaces the job's previous file.
pub(super) async fn save(
    pool: &PgPool,
    job: &Job,
    format: &str,
    file: &Exported,
    max_bytes: i64,
) -> sqlx::Result<bool> {
    let mut tx = tenant(pool, &job.org_id).await?;
    // One save at a time per organization, so two cannot both fit in the room of one.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("prdm:exports:{}", job.org_id))
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM design_exports WHERE expires_at <= now() OR job_id = $1")
        .bind(job.id)
        .execute(&mut *tx)
        .await?;
    let kept: i64 =
        sqlx::query_scalar("SELECT coalesce(sum(bytes), 0)::bigint FROM design_exports")
            .fetch_one(&mut *tx)
            .await?;
    let bytes = i64::try_from(file.content.len()).unwrap_or(i64::MAX);
    if kept.saturating_add(bytes) > max_bytes {
        return Ok(false);
    }
    sqlx::query(
        "INSERT INTO design_exports (org_id, design_id, job_id, format, file_name, media_type, bytes, content, notes, requested_by, expires_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now() + make_interval(secs => $11))",
    )
    .bind(&job.org_id)
    .bind(job.design_id)
    .bind(job.id)
    .bind(format)
    .bind(&file.file_name)
    .bind(file.media_type)
    .bind(i32::try_from(file.content.len()).unwrap_or(i32::MAX))
    .bind(&file.content)
    .bind(Json(&file.notes))
    .bind(&job.requested_by)
    .bind(TTL_SECONDS)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

/// Whether who asked may still see the project, or edit it.
async fn still_may(
    pool: &PgPool,
    org: &str,
    project: Uuid,
    user: &str,
    action: Action,
) -> sqlx::Result<bool> {
    let member: Option<String> = sqlx::query_scalar(
        r#"SELECT "role" FROM "member" WHERE "organizationId" = $1 AND "userId" = $2"#,
    )
    .bind(org)
    .bind(user)
    .fetch_optional(pool)
    .await?;
    let role = match member.as_deref() {
        None => return Ok(false),
        Some("owner" | "admin") => Some(ProjectRole::Admin),
        Some(_) => {
            let mut tx = tenant(pool, org).await?;
            let role: Option<String> = sqlx::query_scalar(
                "SELECT role::text FROM project_members WHERE project_id = $1 AND user_id = $2 AND org_id = $3",
            )
            .bind(project)
            .bind(user)
            .bind(org)
            .fetch_optional(&mut *tx)
            .await?;
            role.as_deref().and_then(ProjectRole::parse)
        }
    };
    Ok(role.is_some_and(|role| can(role, action)))
}

/// Title, kind, section, revision and files of a design.
type DesignRow = (String, String, Option<String>, i32, Vec<String>);

/// The document a design illustrates, with the designs that illustrate it; `None` without a
/// published version.
async fn document(
    pool: &PgPool,
    org: &str,
    source: &Source,
) -> sqlx::Result<Option<(MarkdownDocument, Vec<MarkdownDesign>)>> {
    let Some(document) = source.document else {
        return Ok(None);
    };
    let mut tx = tenant(pool, org).await?;
    let found: Option<(String, String)> = sqlx::query_as(
        "SELECT d.title, v.rendered_markdown FROM documents d JOIN document_versions v ON v.document_id = d.id \
         WHERE d.id = $1 AND d.project_id = $2 ORDER BY v.version_no DESC LIMIT 1",
    )
    .bind(document)
    .bind(source.project)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((title, markdown)) = found else {
        return Ok(None);
    };
    let rows: Vec<DesignRow> = sqlx::query_as(
        "SELECT title, kind::text, section_anchor, revision, \
         ARRAY(SELECT path FROM design_files f WHERE f.design_id = d.id ORDER BY path COLLATE \"C\") \
         FROM design_projects d WHERE project_id = $1 AND document_id = $2 ORDER BY created_at, id",
    )
    .bind(source.project)
    .bind(document)
    .fetch_all(&mut *tx)
    .await?;
    let designs = rows
        .into_iter()
        .map(
            |(title, kind, section_anchor, revision, files)| MarkdownDesign {
                title,
                kind,
                section_anchor,
                revision: u32::try_from(revision).unwrap_or(0),
                files,
            },
        )
        .collect();
    Ok(Some((MarkdownDocument { title, markdown }, designs)))
}

fn render_failure(error: RenderError) -> JobError {
    if error == RenderError::IsolationUnavailable {
        return JobError::new(error.code(), false);
    }
    JobError::new(
        &format!("render_{}", error.code()),
        matches!(error, RenderError::Timeout | RenderError::Failed),
    )
}

fn format_of(request: &ExportRequest) -> Option<Format> {
    Some(match request.format.as_str() {
        "png" => Format::Png,
        "html" => Format::Html,
        "pdf" => Format::Pdf,
        "pptx" => Format::Pptx,
        "zip" => Format::Zip,
        "react" => Format::React,
        "handoff" => Format::Handoff,
        "webm" => Format::Webm,
        _ => return None,
    })
}

fn internal(cause: impl std::fmt::Display) -> JobError {
    tracing::error!(error = %cause, "an export failed");
    JobError::new("internal_error", false)
}

async fn run(
    pool: PgPool,
    renderer: Arc<Renderer>,
    job: Job,
    mut context: JobContext,
) -> Result<(), JobError> {
    let request = ExportRequest::parse(&job.request)
        .ok_or_else(|| JobError::new("invalid_request", false))?;
    sqlx::query("SELECT purge_expired_exports()")
        .execute(&pool)
        .await
        .map_err(internal)?;
    let source = source::load(&pool, &job.org_id, job.design_id)
        .await
        .map_err(internal)?
        .ok_or_else(|| JobError::new("design_gone", false))?;
    let needed = if request.format == "webm" {
        Action::EditDocument
    } else {
        Action::View
    };
    let may = still_may(
        &pool,
        &job.org_id,
        source.project,
        &job.requested_by,
        needed,
    )
    .await
    .map_err(internal)?;
    if !may {
        return Err(JobError::new("access_lost", false));
    }
    let file = if let Some(format) = format_of(&request) {
        let mut asked = Request::new(format);
        asked.screen.clone_from(&request.screen);
        asked.viewport = match request.viewport.as_deref() {
            Some("tablet") => Viewport::Tablet,
            Some("mobile") => Viewport::Mobile,
            _ => Viewport::Desktop,
        };
        let cancel = Cancel::new();
        let order = cancel.clone();
        let mut drawing = tokio::task::spawn_blocking(move || {
            let renderer: &dyn Draw = renderer.as_ref();
            export(renderer, &source.design, &asked, &order)
        });
        let done = tokio::select! {
            done = &mut drawing => done,
            _ = context.aborted() => {
                cancel.cancel();
                // The runner settles an aborted job by why it was aborted.
                let _ = drawing.await;
                return Ok(());
            }
        };
        done.map_err(internal)?.map_err(|error| match error {
            Error::Render(error) => render_failure(error),
            error => JobError::new(error.code(), false),
        })?
    } else {
        let (document, designs) = document(&pool, &job.org_id, &source)
            .await
            .map_err(internal)?
            .ok_or_else(|| JobError::new("no_document", false))?;
        markdown(&document, &designs)
    };
    let saved = save(&pool, &job, &request.format, &file, MAX_BYTES_PER_ORG)
        .await
        .map_err(internal)?;
    if saved {
        Ok(())
    } else {
        Err(JobError::new("export_quota", false))
    }
}

struct Exports {
    pool: PgPool,
    renderer: Arc<Renderer>,
}

impl Handler for Exports {
    fn run(&self, job: Job, context: JobContext) -> BoxFuture<'static, Result<(), JobError>> {
        run(self.pool.clone(), self.renderer.clone(), job, context).boxed()
    }
}

/// What the runners of the `export` and `video` lanes run.
pub(super) fn handler(pool: PgPool, renderer: Arc<Renderer>) -> Arc<dyn Handler> {
    Arc::new(Exports { pool, renderer })
}
