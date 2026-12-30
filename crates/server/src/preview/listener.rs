//! The listener itself.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::{
    extract::State,
    http::{header, HeaderName, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    Router,
};
use prdm_export::{preview, Design};
use sqlx::{types::Json, PgPool};
use tokio::sync::Semaphore;
use uuid::Uuid;

use super::{page, samples, token, PATH_PREFIX};
use crate::{
    auth::{OrgRole, ProjectAccess},
    derived,
    design::{bind, chat, source, FileMeta},
    permissions::ProjectRole,
    state::AppState,
    store::tenant,
};

const REQUESTS_PER_MINUTE: u32 = 120;
/// Each render is a parse of a whole screen.
const CONCURRENT_RENDERS: usize = 4;
/// `PROJECT_SOURCE_KEY`.
const PROJECT_KEY: &str = "proyecto";

pub(super) type Failure = Box<dyn std::error::Error + Send + Sync>;

pub(super) struct Preview {
    pub(super) pool: PgPool,
    state: AppState,
    secret: String,
    app_origin: String,
    renders: Semaphore,
    /// Requests of each person since the window of a minute began.
    window: Mutex<(Instant, HashMap<String, u32>)>,
}

/// The preview origin, for [`crate::serve`].
pub(crate) fn listener(state: AppState, secret: &str, app_origin: &str) -> Router {
    let shared = Arc::new(Preview {
        pool: state.pool().clone(),
        state,
        secret: secret.into(),
        app_origin: app_origin.into(),
        renders: Semaphore::new(CONCURRENT_RENDERS),
        window: Mutex::new((Instant::now(), HashMap::new())),
    });
    Router::new().fallback(handle).with_state(shared)
}

impl Preview {
    fn answer(&self, status: StatusCode, kind: &str, nonce: &str, body: String) -> Response {
        let csp = page::content_security_policy(nonce, &self.app_origin);
        let headers: [(HeaderName, String); 7] = [
            (header::CONTENT_TYPE, kind.into()),
            (header::CONTENT_SECURITY_POLICY, csp),
            (
                HeaderName::from_static("permissions-policy"),
                page::PERMISSIONS_POLICY.into(),
            ),
            (header::REFERRER_POLICY, "no-referrer".into()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (header::CACHE_CONTROL, "no-store".into()),
            (header::X_DNS_PREFETCH_CONTROL, "off".into()),
        ];
        (status, headers, body).into_response()
    }

    fn text(&self, status: StatusCode, message: &str) -> Response {
        match page::nonce() {
            Ok(nonce) => self.answer(status, "text/plain; charset=utf-8", &nonce, message.into()),
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }

    fn not_found(&self) -> Response {
        self.text(StatusCode::NOT_FOUND, "not found")
    }

    fn too_many(&self, seconds: u64) -> Response {
        let Ok(nonce) = page::nonce() else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        let body = page::busy(&nonce, &self.app_origin, seconds);
        let mut response = self.answer(
            StatusCode::TOO_MANY_REQUESTS,
            "text/html; charset=utf-8",
            &nonce,
            body,
        );
        if let Ok(value) = seconds.to_string().parse() {
            response.headers_mut().insert(header::RETRY_AFTER, value);
        }
        response
    }

    /// 0 to go ahead, or the seconds left of a spent window.
    fn wait(&self, user: &str) -> u64 {
        let mut window = self.window.lock().unwrap_or_else(PoisonError::into_inner);
        let spent = window.0.elapsed();
        if spent >= Duration::from_secs(60) {
            *window = (Instant::now(), HashMap::new());
        }
        let count = window.1.entry(user.to_owned()).or_default();
        *count += 1;
        if *count > REQUESTS_PER_MINUTE {
            60_u64.saturating_sub(window.0.elapsed().as_secs()).max(1)
        } else {
            0
        }
    }

    /// The screen with the data its viewer may see written in, read on every request. A source that
    /// fails is left out: its numbers say they have no data, and the others are shown.
    async fn live(&self, claims: &token::Claims, html: String) -> Result<String, Failure> {
        let mut wanted = Vec::new();
        bind::sources(&html, &mut wanted).ok_or("the screen is too complex")?;
        let mut data = HashMap::new();
        if !wanted.is_empty() {
            if let Some(access) = self.access(claims).await? {
                for source in &wanted {
                    if source == PROJECT_KEY {
                        if let Ok((reading, _)) =
                            derived::project_reading(&self.state, &access).await
                        {
                            data.insert(source.clone(), reading);
                        } else {
                            tracing::error!("the data of a preview failed");
                        }
                        continue;
                    }
                    match chat::data_reading(&self.state, &access, source).await {
                        Ok(Some((reading, _, false))) if !reading.is_null() => {
                            data.insert(source.clone(), reading);
                        }
                        Ok(_) => {}
                        Err(_) => tracing::error!("the data of a preview failed"),
                    }
                }
            }
        }
        Ok(bind::bind(&html, &data).ok_or("the screen is too complex")?)
    }

    /// Who the link was made for, with the least a reader may have.
    async fn access(&self, claims: &token::Claims) -> Result<Option<ProjectAccess>, Failure> {
        let found = self
            .project(&claims.org, &claims.project, &claims.user)
            .await?;
        let Some((org_id, project)) = found else {
            return Ok(None);
        };
        let mut tx = tenant(&self.pool, &org_id).await?;
        let graph_project_id =
            sqlx::query_scalar("SELECT graph_project_id FROM projects WHERE id = $1")
                .bind(project)
                .fetch_one(&mut *tx)
                .await?;
        Ok(Some(ProjectAccess {
            user_id: claims.user.clone(),
            org_id,
            org_role: OrgRole::Member,
            project_id: project.to_string(),
            graph_project_id,
            role: ProjectRole::Viewer,
        }))
    }

    /// The organization and project `user` can view, if they still can.
    pub(super) async fn project(
        &self,
        org_slug: &str,
        project_slug: &str,
        user: &str,
    ) -> Result<Option<(String, Uuid)>, Failure> {
        let member: Option<(String, String)> = sqlx::query_as(
            r#"SELECT o."id", m."role" FROM "organization" o
               JOIN "member" m ON m."organizationId" = o."id" AND m."userId" = $2
               WHERE o."slug" = $1"#,
        )
        .bind(org_slug)
        .bind(user)
        .fetch_optional(&self.pool)
        .await?;
        let Some((org, role)) = member else {
            return Ok(None);
        };
        let mut tx = tenant(&self.pool, &org).await?;
        // Any role of the project may view; owners and admins of the organization need none.
        let project: Option<Uuid> = sqlx::query_scalar(
            "SELECT p.id FROM projects p WHERE p.org_id = $1 AND p.slug = $2 AND ($3 OR EXISTS \
             (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.org_id = p.org_id AND m.user_id = $4))",
        )
        .bind(&org)
        .bind(project_slug)
        .bind(role == "owner" || role == "admin")
        .bind(user)
        .fetch_optional(&mut *tx)
        .await?;
        Ok(project.map(|project| (org, project)))
    }

    /// The screen the link names, if the person it was made for can still see it.
    async fn find(&self, claims: &token::Claims, path: &str) -> Result<Option<Screen>, Failure> {
        if !is_screen(path) {
            return Ok(None);
        }
        let found = self
            .project(&claims.org, &claims.project, &claims.user)
            .await?;
        let (Some((org, project)), Ok(design)) = (found, Uuid::parse_str(&claims.design)) else {
            return Ok(None);
        };
        let mut tx = tenant(&self.pool, &org).await?;
        let Some(head) = source::head(&mut tx, design)
            .await?
            .filter(|head| head.project_id == project)
        else {
            return Ok(None);
        };
        let files: Option<Json<Vec<FileMeta>>> = sqlx::query_scalar(
            "SELECT files FROM design_revisions WHERE design_id = $1 AND number = $2",
        )
        .bind(design)
        .bind(claims.revision)
        .fetch_optional(&mut *tx)
        .await?;
        let files = files.map_or_default(|files| files.0);
        let Some(requested) = files.iter().find(|file| file.path == path) else {
            return Ok(None);
        };
        let tokens_css = if claims.pinned == Some(true) {
            let pin: Option<Option<String>> = sqlx::query_scalar(
                "SELECT tokens_css FROM design_pins WHERE design_id = $1 AND revision = $2 ORDER BY seq DESC LIMIT 1",
            )
            .bind(design)
            .bind(claims.revision)
            .fetch_optional(&mut *tx)
            .await?;
            let Some(css) = pin else { return Ok(None) };
            css
        } else {
            None
        };
        // Read on every request: a token changes without the design changing.
        let tokens_css = match tokens_css {
            Some(css) => Some(css),
            None => source::system_tokens(&mut tx, head.project_id)
                .await?
                .0
                .map(|tokens| tokens.to_css()),
        };
        let version = "SELECT content FROM design_file_versions WHERE design_id = $1 AND path = $2 AND version = $3";
        let content: Option<String> = sqlx::query_scalar(version)
            .bind(design)
            .bind(path)
            .bind(requested.version)
            .fetch_optional(&mut *tx)
            .await?;
        let Some(content) = content else {
            return Ok(None);
        };
        let referenced: HashSet<String> =
            prdm_export::sanitize::embedded_references(&content, path);
        let mut screen = Design::new(&head.title);
        screen.deck = head.kind == "deck";
        for file in &files {
            if is_screen(&file.path) {
                screen.files.insert(file.path.clone(), String::new());
            } else if referenced.contains(&file.path) {
                let other: Option<String> = sqlx::query_scalar(version)
                    .bind(design)
                    .bind(&file.path)
                    .bind(file.version)
                    .fetch_optional(&mut *tx)
                    .await?;
                screen
                    .files
                    .insert(file.path.clone(), other.unwrap_or_default());
            }
        }
        screen.files.insert(path.into(), content);
        screen.images = source::images(&mut tx, head.conversation_id, &referenced)
            .await?
            .into_iter()
            .collect();
        Ok(Some(Screen { screen, tokens_css }))
    }

    async fn shown(&self, kind: samples::Sample, token: &str) -> Result<Response, Failure> {
        let now = chrono::Utc::now().timestamp_millis();
        let claims = token::verify_claims(token, kind.purpose(), &self.secret, now);
        let Some(claims) = claims else {
            return Ok(self.not_found());
        };
        let wait = self.wait(claims["user"].as_str().unwrap_or_default());
        if wait > 0 {
            return Ok(self.too_many(wait));
        }
        let Ok(_turn) = self.renders.try_acquire() else {
            return Ok(self.too_many(1));
        };
        let Some(html) = self.sample(kind, &claims).await? else {
            return Ok(self.not_found());
        };
        let nonce = page::nonce().map_err(|error| error.to_string())?;
        let body =
            page::screen(&html, None, &nonce, &self.app_origin).ok_or("the page has no head")?;
        Ok(self.answer(StatusCode::OK, "text/html; charset=utf-8", &nonce, body))
    }

    async fn design(&self, token: &str, path: &str) -> Result<Response, Failure> {
        let now = chrono::Utc::now().timestamp_millis();
        let Some(claims) = token::verify(token, &self.secret, now) else {
            return Ok(self.not_found());
        };
        let wait = self.wait(&claims.user);
        if wait > 0 {
            return Ok(self.too_many(wait));
        }
        // Access is checked on every request.
        let Some(found) = self.find(&claims, path).await? else {
            return Ok(self.not_found());
        };
        let Ok(_turn) = self.renders.try_acquire() else {
            return Ok(self.too_many(1));
        };
        let name = path.to_owned();
        let rendered = tokio::task::spawn_blocking(move || {
            preview(&found.screen, &name).map(|html| (html, found.tokens_css))
        })
        .await?;
        let (html, tokens_css) = rendered?;
        let html = self.live(&claims, html).await?;
        let nonce = page::nonce().map_err(|error| error.to_string())?;
        let body = page::screen(&html, tokens_css.as_deref(), &nonce, &self.app_origin)
            .ok_or("the page has no head")?;
        Ok(self.answer(StatusCode::OK, "text/html; charset=utf-8", &nonce, body))
    }
}

pub(super) fn is_screen(path: &str) -> bool {
    // Node compares the extension by its exact case.
    path.rsplit_once('.').is_some_and(|(_, end)| end == "html")
}

struct Screen {
    screen: Design,
    tokens_css: Option<String>,
}

async fn handle(State(state): State<Arc<Preview>>, method: Method, uri: Uri) -> Response {
    if method != Method::GET {
        return state.text(StatusCode::METHOD_NOT_ALLOWED, "method not allowed");
    }
    let path = uri.path();
    let done = if let Some((token, file)) = path
        .strip_prefix(PATH_PREFIX)
        .and_then(|rest| rest.split_once('/'))
    {
        state.design(token, file).await
    } else if let Some((kind, token)) = samples::Sample::of(path) {
        state.shown(kind, token).await
    } else {
        Ok(state.not_found())
    };
    // Nothing of the address is logged: it carries the token.
    done.unwrap_or_else(|_| {
        tracing::error!("a design preview failed");
        state.text(StatusCode::INTERNAL_SERVER_ERROR, "the preview failed")
    })
}
