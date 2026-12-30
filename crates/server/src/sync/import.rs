//! `POST .../import` (`import.ts` and `import-repository.ts`): the one bootstrap of an empty project
//! from a local repository.

use std::{
    collections::{BTreeMap, BTreeSet},
    net::SocketAddr,
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Path, Request, State},
    http::header,
    response::{IntoResponse, Response},
    routing::post,
    Extension, Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::{types::Json as Stored, PgConnection};
use uuid::Uuid;

use super::{
    length, limit,
    prdm_yaml::{self, safe_path, ProjectFile},
    read, refusal, strict, token_project, Ctx,
};
use crate::{
    auth::{BearerAuth, Scope, Token},
    derived,
    engine::project_if_dirty,
    error::ApiError,
    forwarded,
    permissions::Action,
    rules::{frontmatter_document::ParsedDoc, scan::scan_contents},
    state::AppState,
    store::{self, audit, code_state, counters, documents, StoreError},
};

/// `MAX_IMPORT_BODY_BYTES`, `MAX_IMPORT_DOCUMENTS` and `MAX_IMPORT_DOCUMENT_BYTES`.
const BODY_LIMIT: usize = 10 * 1024 * 1024;
const MAX_DOCUMENTS: usize = 5000;
const MAX_DOCUMENT_CHARS: usize = 1_000_000;
/// `DEFAULT_IMPORT_RATE_LIMIT_PER_MINUTE`.
const PER_MINUTE: u32 = 10;
/// Node's lock of the import of a project.
const IMPORT_LOCK_SALT: i64 = 0x5044_4930;
/// `IMPORT_ACTOR_ID`.
const ACTOR: &str = "system:import";

pub(super) fn router() -> Router<AppState> {
    Router::new().route("/api/v1/projects/{graph_project_id}/import", post(import))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Import {
    #[serde(rename = "schema_version")]
    schema_version: u64,
    prdm_yaml: String,
    documents: Vec<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    baseline_json: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Source {
    source_path: String,
    content: String,
}

impl Import {
    fn holds(&self) -> bool {
        self.schema_version == 1
            && length(&self.prdm_yaml, 1, 200_000)
            && self.documents.len() <= MAX_DOCUMENTS
            && self.documents.iter().all(|d| {
                length(&d.source_path, 1, 1000) && length(&d.content, 0, MAX_DOCUMENT_CHARS)
            })
            && self
                .baseline_json
                .as_ref()
                .is_none_or(|b| length(b, 0, MAX_DOCUMENT_CHARS))
    }
}

/// `.prdm/baseline.json`: what `parseBaselineJson` keeps of it.
#[derive(Serialize, Deserialize)]
struct Baseline {
    version: u64,
    docs: BTreeMap<String, String>,
    governs: BTreeMap<String, BTreeMap<String, Option<String>>>,
}

fn baseline(text: &str) -> Result<Baseline, String> {
    let invalid = |what: &str| {
        format!("invalid .prdm/baseline.json: .prdm/baseline.json {what}; restore it from git or delete it to re-baseline")
    };
    let value: Value = serde_json::from_str(text).map_err(|_| invalid("is not valid JSON"))?;
    // An array would deserialize too.
    let value = value.is_object().then_some(value);
    value
        .and_then(|value| Baseline::deserialize(value).ok())
        .filter(|baseline| baseline.version == 1)
        .ok_or_else(|| invalid("has an invalid baseline format"))
}

/// `assertSafeImportSourcePath`: the document sits directly in the folder of its kind, named after its
/// id.
fn placed(doc: &ParsedDoc, file: &ProjectFile) -> Result<(), String> {
    let (id, path) = (doc.id(), doc.node.source_path.as_str());
    let folder = file.folders.get(doc.kind()).map_or("", String::as_str);
    let name = path
        .strip_prefix(folder)
        .and_then(|rest| rest.strip_prefix('/'));
    let wrong = if path.contains('\0') {
        "source_path must not contain NUL bytes".to_owned()
    } else if path.contains('\\') {
        "source_path must use forward slashes".to_owned()
    } else if path.starts_with('/') {
        "source_path must be a relative path".to_owned()
    } else if !safe_path(path) {
        "source_path must not contain \".\" or \"..\" segments".to_owned()
    } else {
        match name {
            None => format!(
                "source_path must be inside \"{folder}\" (its kind's folder), got \"{path}\""
            ),
            Some(name) if name.is_empty() || name.contains('/') => {
                format!("source_path must be directly inside \"{folder}\" (no subdirectories)")
            }
            Some(name) if !name.starts_with(id) => {
                format!("source_path's file name must start with \"{id}\", got \"{name}\"")
            }
            Some(name) if name.strip_suffix(".md").is_none() => {
                "source_path must end with \".md\"".to_owned()
            }
            Some(_) => return Ok(()),
        }
    };
    Err(format!("{id}: {wrong}"))
}

fn parsed(sources: &[Source], file: &ProjectFile) -> Result<Vec<ParsedDoc>, String> {
    let scan = scan_contents(
        sources
            .iter()
            .map(|s| (s.source_path.as_str(), s.content.as_str())),
    );
    if !scan.errors.is_empty() {
        let errors: Vec<String> = scan
            .errors
            .iter()
            .map(|e| format!("{}: {}", e.path, e.error))
            .collect();
        return Err(format!("invalid document(s): {}", errors.join("; ")));
    }
    if scan.docs.len() != sources.len() {
        return Err("one or more documents could not be parsed as prdm documents (missing id/type frontmatter)".to_owned());
    }
    scan.docs.iter().try_for_each(|doc| placed(doc, file))?;
    Ok(scan.docs)
}

/// What the request brings, or why it is refused, in the order of `import.ts`.
fn checked(input: &Import) -> Result<(ProjectFile, Vec<ParsedDoc>, Option<Baseline>), String> {
    let file = prdm_yaml::parse(&input.prdm_yaml)
        .map_err(|error| format!("invalid .prdm.yaml: .prdm.yaml is invalid: {error}"))?;
    let docs = parsed(&input.documents, &file)?;
    let baseline = input.baseline_json.as_deref().map(baseline).transpose()?;
    Ok((file, docs, baseline))
}

async fn import(
    State(state): State<AppState>,
    State(auth): State<BearerAuth>,
    Extension(ctx): Extension<Ctx>,
    token: Token,
    Path(graph_project_id): Path<String>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request<Body>,
) -> Response {
    let (parts, body) = request.into_parts();
    let project = token_project(
        &state,
        &auth,
        &parts.headers,
        &token,
        Scope::ImportWrite,
        &graph_project_id,
        Some(Action::Import),
    );
    let project = match project.await {
        Ok(project) => project,
        Err(refused) => return refused,
    };
    // A token without a user never holds `import:write`; should one, it imports nothing.
    let Some(user) = token.user_id.clone() else {
        return ApiError::forbidden().into_response();
    };
    if let Err(refused) = limit(&ctx.imports, &token.token_id, PER_MINUTE) {
        return refused;
    }
    let body = match read(body, BODY_LIMIT).await {
        Ok(body) => body,
        Err(refused) => return refused,
    };
    let Some(input) = strict::<Import>(&parts.headers, &body).filter(Import::holds) else {
        return refusal(&parts.headers, &body, "invalid import request body");
    };
    let (file, docs, baseline) = match checked(&input) {
        Ok(checked) => checked,
        Err(message) => return ApiError::validation(message).into_response(),
    };
    let ip = forwarded::client_ip(&parts.headers, peer.ip(), ctx.trust_proxy).to_string();
    let user_agent = parts
        .headers
        .get(header::USER_AGENT)
        .and_then(|value| value.to_str().ok());
    let entry = audit::Entry {
        project_id: Some(project),
        actor_type: "user".to_owned(),
        actor_id: user,
        action: "project.imported".to_owned(),
        target: graph_project_id,
        ip: Some(ip),
        user_agent: user_agent.map(str::to_owned),
        ..audit::Entry::default()
    };
    let write = Write {
        sources: &input.documents,
        docs: &docs,
        grandfathered: file.grandfathered,
        baseline,
    };
    match write.run(&state, &token.org_id, entry).await {
        Ok(true) => {
            publish_graph(&state, &token.org_id, project).await;
            let documents: Vec<Value> = docs
                .iter()
                .map(|d| json!({ "id": d.id(), "sourcePath": d.node.source_path }))
                .collect();
            Json(json!({ "imported": documents.len(), "documents": documents })).into_response()
        }
        Ok(false) => ApiError::conflict(
            "the target project already has documents; import requires an empty project",
        )
        .into_response(),
        Err(error) => ApiError::internal(error).into_response(),
    }
}

/// Publishes what was just imported. A failure is logged: the project stays dirty and a later read
/// or write retries.
async fn publish_graph(state: &AppState, org_id: &str, project: Uuid) {
    let published = async {
        let graph = state.publisher()?;
        let project = derived::project(state, org_id, &project.to_string()).await?;
        project_if_dirty(state.pool(), &graph, &project)
            .await
            .map_err(ApiError::internal)
    };
    if published.await.is_err() {
        tracing::error!("graph projection failed after import, will retry");
    }
}

struct Write<'a> {
    sources: &'a [Source],
    /// In the order of `sources`.
    docs: &'a [ParsedDoc],
    grandfathered: Vec<Value>,
    baseline: Option<Baseline>,
}

/// A work order that arrives with what normally only the engine writes.
fn privileged(doc: &ParsedDoc) -> bool {
    let filled = |key: &str| match doc.frontmatter.get(key) {
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(map)) => !map.is_empty(),
        _ => false,
    };
    doc.kind() == "WO" && (filled("resolved_by") || filled("blueprint_hashes"))
}

/// The commits the imported work orders name as theirs.
fn resolved_by(docs: &[ParsedDoc]) -> BTreeSet<&str> {
    let sha = |sha: &&str| {
        (7..=40).contains(&sha.len()) && sha.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    };
    docs.iter()
        .filter(|doc| doc.kind() == "WO")
        .flat_map(|doc| doc.list("resolved_by"))
        .filter(sha)
        .collect()
}

impl Write<'_> {
    /// Everything in one transaction; `false` when the project already has documents.
    async fn run(
        self,
        state: &AppState,
        org_id: &str,
        mut entry: audit::Entry,
    ) -> Result<bool, StoreError> {
        let Some(project) = entry.project_id else {
            return Err(StoreError::Refused("no project".to_owned()));
        };
        let mut tx = store::tenant(state.pool(), org_id).await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, $2))")
            .bind(project.to_string())
            .bind(IMPORT_LOCK_SALT)
            .execute(&mut *tx)
            .await?;
        let taken: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM documents WHERE project_id = $1)")
                .bind(project)
                .fetch_one(&mut *tx)
                .await?;
        if taken {
            return Ok(false);
        }
        self.documents(&mut tx, project).await?;
        let commits = resolved_by(self.docs);
        for sha in &commits {
            sqlx::query(
                "INSERT INTO commits (project_id, org_id, sha, trust, author, date, subject) \
                 VALUES ($1, $2, $3, 'import', $4, date_trunc('milliseconds', now()), \
                 '(imported)') ON CONFLICT (project_id, sha) DO NOTHING",
            )
            .bind(project)
            .bind(org_id)
            .bind(sha)
            .bind(ACTOR)
            .execute(&mut *tx)
            .await?;
        }
        if !self.grandfathered.is_empty() {
            sqlx::query(
                "UPDATE projects SET settings = settings || jsonb_build_object('lifecycle', \
                 coalesce(settings->'lifecycle', '{}'::jsonb) || \
                 jsonb_build_object('grandfathered', $2::jsonb)) WHERE id = $1",
            )
            .bind(project)
            .bind(Stored(&self.grandfathered))
            .execute(&mut *tx)
            .await?;
        }
        // Without this the graph stays empty until the next write.
        code_state::mark_graph_dirty(&mut tx, project).await?;
        if let Some(baseline) = &self.baseline {
            sqlx::query(
                "INSERT INTO project_baselines (project_id, org_id, baseline) VALUES ($1, $2, $3) \
                 ON CONFLICT (project_id) DO UPDATE SET baseline = $3, updated_at = now()",
            )
            .bind(project)
            .bind(org_id)
            .bind(Stored(baseline))
            .execute(&mut *tx)
            .await?;
        }
        let privileged: Vec<&str> = self
            .docs
            .iter()
            .filter(|doc| privileged(doc))
            .map(ParsedDoc::id)
            .collect();
        entry.metadata = Map::from_iter([
            ("documentsImported".to_owned(), self.docs.len().into()),
            ("importedCommitShas".to_owned(), commits.len().into()),
            (
                "grandfatheredImported".to_owned(),
                (!self.grandfathered.is_empty()).into(),
            ),
            (
                "baselineImported".to_owned(),
                self.baseline.is_some().into(),
            ),
            ("privilegedWorkOrders".to_owned(), privileged.into()),
        ]);
        audit::record(&mut tx, &entry).await?;
        tx.commit().await?;
        Ok(true)
    }

    /// Each document published with its first version, holding the exact text that was sent, and the
    /// id counters moved past them.
    async fn documents(&self, conn: &mut PgConnection, project: Uuid) -> Result<(), StoreError> {
        let mut last: BTreeMap<&str, i32> = BTreeMap::new();
        for (source, doc) in self.sources.iter().zip(self.docs) {
            let content = source.content.as_str();
            let hash = doc.node.content_hash.as_str();
            let row = documents::insert(
                &mut *conn,
                documents::NewDocument {
                    project,
                    doc_id: doc.id(),
                    kind: doc.kind(),
                    title: &doc.node.title,
                    source_path: &doc.node.source_path,
                    origin: "import",
                    workflow_state: "published",
                    published: Some((content, hash)),
                    created_by: None,
                },
            )
            .await?;
            let (version, _) = documents::add_version(
                &mut *conn,
                documents::NewVersion {
                    document: row,
                    reason: "import",
                    rendered_markdown: content,
                    frontmatter: &doc.frontmatter,
                    content_hash: hash,
                    contributors: &[ACTOR.to_owned()],
                    created_by: None,
                },
            )
            .await?;
            documents::set_content(&mut *conn, row, content, hash, version).await?;
            if let Some(seq) = doc.id().rsplit('-').next().and_then(|n| n.parse().ok()) {
                let known = last.entry(doc.kind()).or_default();
                *known = (*known).max(seq);
            }
        }
        for (kind, seq) in last {
            counters::seed_at_least(&mut *conn, project, kind, seq).await?;
        }
        Ok(())
    }
}
