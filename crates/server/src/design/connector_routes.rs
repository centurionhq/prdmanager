//! The data sources of a project's designs (`api/connectors.ts`, `connectors/`, SDD-156): anyone who sees
//! the project sees which there are and how fresh a board is; only an administrator saves or tries one. A
//! credential goes in and never comes back, and it is never sent to a host it was not entered for. A board
//! that reads the project's own metrics is Node's.

use std::time::Duration;

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::{DateTime, Utc};
use prdm_design_html::{dom::ROOT, parse::parse_document};
use regex::Regex;
use reqwest::Url;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    requests,
    routes::{ok, Answer, Call, Stop},
};
use crate::{
    auth::random_bytes,
    designs::iso,
    egress::{Egress, EgressOptions, GetOptions},
    error::ApiError,
    permissions::{can, Action},
};

const PROJECT_KEY: &str = "proyecto";
const PROJECT_NAME: &str = "Métricas del proyecto";
const MAX_CONNECTORS: i64 = 20;
const MAX_SOURCES: usize = 10;
const MAX_RESPONSE: usize = 256 * 1024;
const COLUMNS: &str =
    "id, key, name, url, min_interval_seconds, secret IS NOT NULL AS has_credential, \
    attempted_at, last_success_at, last_failure_at";

#[derive(sqlx::FromRow)]
struct Record {
    id: Uuid,
    key: String,
    name: String,
    url: String,
    min_interval_seconds: i32,
    has_credential: bool,
    attempted_at: Option<DateTime<Utc>>,
    last_success_at: Option<DateTime<Utc>>,
    last_failure_at: Option<DateTime<Utc>>,
}

impl Record {
    fn host(&self) -> String {
        Url::parse(&self.url)
            .ok()
            .and_then(|url| url.host_str().map(str::to_owned))
            .unwrap_or_default()
    }

    fn dto(&self, admin: bool) -> Value {
        let status = if self.last_failure_at.is_some() {
            "down"
        } else if self.last_success_at.is_some() {
            "ok"
        } else {
            "unknown"
        };
        json!({
            "id": self.id, "key": self.key, "name": self.name, "kind": "http_json",
            "host": self.host(),
            // The whole address may name things only who configures it should see.
            "url": admin.then_some(&self.url), "hasCredential": self.has_credential,
            "minIntervalSeconds": self.min_interval_seconds, "status": status,
            "lastSuccessAt": self.last_success_at.map(iso),
            "lastFailureAt": self.last_failure_at.map(iso),
        })
    }

    fn retry_at(&self) -> Option<String> {
        let interval = Duration::from_secs(u64::try_from(self.min_interval_seconds).ok()?);
        self.attempted_at.map(|at| iso(at + interval))
    }
}

fn binding(project: Uuid, connector: Uuid) -> String {
    format!("{project}:{connector}")
}

/// `v1.iv.tag.body`, tied to its project and connector: a row's ciphertext opens nowhere else.
fn seal(key: &[u8; 32], secret: &str, bound: &str) -> Result<String, ApiError> {
    let iv: [u8; 12] = random_bytes();
    let payload = Payload {
        msg: secret.as_bytes(),
        aad: bound.as_bytes(),
    };
    let mut body = Aes256Gcm::new(key.into())
        .encrypt(Nonce::from_slice(&iv), payload)
        .map_err(|_| ApiError::internal("sealing failed"))?;
    let tag = body.split_off(body.len() - 16);
    let text = |bytes: &[u8]| STANDARD.encode(bytes);
    Ok(format!("v1.{}.{}.{}", text(&iv), text(&tag), text(&body)))
}

fn open(key: &[u8; 32], sealed: &str, bound: &str) -> Option<String> {
    let mut parts = sealed.split('.');
    if parts.next()? != "v1" {
        return None;
    }
    let mut part = || STANDARD.decode(parts.next()?).ok();
    let (iv, tag, mut body) = (part()?, part()?, part()?);
    if iv.len() != 12 || tag.len() != 16 {
        return None;
    }
    body.extend(tag);
    let payload = Payload {
        msg: &body,
        aad: bound.as_bytes(),
    };
    let plain = Aes256Gcm::new(key.into())
        .decrypt(Nonce::from_slice(&iv), payload)
        .ok()?;
    String::from_utf8(plain).ok()
}

/// The only way out of a connector: listed hosts, no redirect, so the credential reaches no other.
fn egress(call: &Call) -> Egress {
    Egress::new(EgressOptions {
        allowed_hosts: call.env.connector_hosts.clone(),
        max_bytes: MAX_RESPONSE,
        max_redirects: 0,
        timeout: Duration::from_secs(8),
        ..EgressOptions::default()
    })
}

struct Input {
    name: String,
    url: String,
    credential: Option<String>,
    interval: i32,
}

fn input(call: &Call) -> Result<Input, Stop> {
    let body = call.body()?;
    let body = requests::object(
        &body,
        &["name", "url", "minIntervalSeconds"],
        &["credential"],
    )
    .ok_or(Stop::Node)?;
    let name = body["name"].as_str().map(requests::trimmed);
    let name = name
        .filter(|name| (1..=80).contains(&name.encode_utf16().count()) && !name.contains('\0'))
        .ok_or(Stop::Node)?;
    let url = requests::text(&body["url"], 1, 2000).ok_or(Stop::Node)?;
    let parsed = Url::parse(url).map_err(|_| Stop::Node)?;
    let plain = parsed.scheme() == "https"
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.fragment().is_none_or(str::is_empty);
    let interval = requests::integer(&body["minIntervalSeconds"], 60)
        .filter(|seconds| *seconds <= 86_400)
        .ok_or(Stop::Node)?;
    // Printable ASCII: it goes in a header.
    let credential = match body.get("credential") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|c| {
                    (1..=2000).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_graphic())
                })
                .ok_or(Stop::Node)?
                .to_owned(),
        ),
    };
    let allowed = parsed
        .host_str()
        .is_some_and(|host| egress(call).allows(host));
    let keyless = credential.is_some() && call.env.connector_key.is_none();
    if !plain || !allowed || keyless {
        return Err(Stop::Node);
    }
    Ok(Input {
        name: name.to_owned(),
        url: url.to_owned(),
        credential,
        interval,
    })
}

/// A source's key from its name.
fn source_key(name: &str) -> Option<String> {
    use unicode_normalization::UnicodeNormalization;
    let folded: String = name
        .nfd()
        .filter(|c| !matches!(c, '\u{300}'..='\u{36f}'))
        .collect::<String>()
        .to_lowercase();
    let mut key = String::new();
    for c in folded.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            key.push(c);
        } else if !key.ends_with('-') {
            key.push('-');
        }
    }
    let key: String = key
        .trim_start_matches(|c: char| !c.is_ascii_lowercase())
        .chars()
        .take(40)
        .collect();
    let key = key.trim_end_matches('-');
    (!key.is_empty()).then(|| key.to_owned())
}

async fn records(call: &Call) -> Result<Vec<Record>, Stop> {
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let query =
        format!("SELECT {COLUMNS} FROM project_connectors WHERE project_id = $1 ORDER BY name, id");
    Ok(sqlx::query_as(&query)
        .bind(call.project()?)
        .fetch_all(&mut *tx)
        .await?)
}

async fn record(call: &Call, id: Uuid) -> Result<Option<Record>, Stop> {
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let query =
        format!("SELECT {COLUMNS} FROM project_connectors WHERE id = $1 AND project_id = $2");
    Ok(sqlx::query_as(&query)
        .bind(id)
        .bind(call.project()?)
        .fetch_optional(&mut *tx)
        .await?)
}

async fn owned(call: &Call) -> Result<Record, Stop> {
    call.require(Action::ManageProjectSettings)?;
    let id = call.id("connector_id")?;
    record(call, id).await?.ok_or(Stop::Node)
}

async fn audit(call: &Call, action: &str, target: Uuid, metadata: Value) -> Result<(), Stop> {
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    call.audit(&mut tx, action, target, metadata).await?;
    tx.commit().await?;
    Ok(())
}

pub(super) async fn list(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::View)?;
    let admin = can(call.access.role, Action::ManageProjectSettings);
    let own = records(call).await?;
    let internal = json!({
        "id": PROJECT_KEY, "key": PROJECT_KEY, "name": PROJECT_NAME, "kind": "internal",
        "host": null, "url": null, "hasCredential": false, "minIntervalSeconds": 60,
        "status": "ok", "lastSuccessAt": null, "lastFailureAt": null,
    });
    let connectors: Vec<Value> = std::iter::once(internal)
        .chain(own.iter().map(|record| record.dto(admin)))
        .collect();
    ok(json!({
        "connectors": connectors, "canManage": admin, "httpEnabled": egress(call).enabled(),
        "credentialsEnabled": call.env.connector_key.is_some(),
    }))
}

pub(super) async fn create(call: &Call) -> Result<Answer, Stop> {
    call.require(Action::ManageProjectSettings)?;
    let input = input(call)?;
    let key = source_key(&input.name)
        .filter(|key| key != PROJECT_KEY)
        .ok_or(Stop::Node)?;
    let project = call.project()?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    // One at a time per project, so two cannot both take the last place.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("prdm:connectors:{project}"))
        .execute(&mut *tx)
        .await?;
    let total: i64 =
        sqlx::query_scalar("SELECT count(*) FROM project_connectors WHERE project_id = $1")
            .bind(project)
            .fetch_one(&mut *tx)
            .await?;
    if total >= MAX_CONNECTORS {
        return Err(Stop::Node);
    }
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO project_connectors (org_id, project_id, key, created_by, name, url, min_interval_seconds) \
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING id",
    )
    .bind(&call.access.org_id)
    .bind(project)
    .bind(&key)
    .bind(&call.access.user_id)
    .bind(&input.name)
    .bind(&input.url)
    .bind(input.interval)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Stop::Node)?;
    if let (Some(credential), Some(secret)) = (&input.credential, &call.env.connector_key) {
        sqlx::query("UPDATE project_connectors SET secret = $2 WHERE id = $1")
            .bind(id)
            .bind(seal(secret, credential, &binding(project, id))?)
            .execute(&mut *tx)
            .await?;
    }
    let host = Url::parse(&input.url).ok();
    let metadata = json!({
        "host": host.as_ref().and_then(Url::host_str), "credential": input.credential.is_some(),
    });
    call.audit(&mut tx, "connector.created", id, metadata)
        .await?;
    tx.commit().await?;
    let saved = record(call, id).await?.ok_or_else(ApiError::not_found)?;
    ok(json!({ "connector": saved.dto(true) }))
}

pub(super) async fn update(call: &Call) -> Result<Answer, Stop> {
    let current = owned(call).await?;
    let input = input(call)?;
    let host = Url::parse(&input.url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_default();
    if input.credential.is_none() && current.has_credential && host != current.host() {
        return Err(Stop::Node);
    }
    let project = call.project()?;
    let secret = match (&input.credential, &call.env.connector_key) {
        (Some(credential), Some(key)) => {
            Some(seal(key, credential, &binding(project, current.id))?)
        }
        _ => None,
    };
    // Keeping the credential, nothing changes if there is another address by now.
    let keeping = secret.is_none().then_some(&current.url);
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let saved: Option<Uuid> = sqlx::query_scalar(
        "UPDATE project_connectors SET name = $3, url = $4, min_interval_seconds = $5, \
         secret = COALESCE($6, secret), updated_at = now(), attempted_at = NULL, last_success_at = NULL, \
         last_failure_at = NULL, cached_data = NULL \
         WHERE id = $1 AND project_id = $2 AND ($7::text IS NULL OR url = $7) RETURNING id",
    )
    .bind(current.id)
    .bind(project)
    .bind(&input.name)
    .bind(&input.url)
    .bind(input.interval)
    .bind(&secret)
    .bind(keeping)
    .fetch_optional(&mut *tx)
    .await?;
    let id = saved.ok_or(Stop::Node)?;
    let metadata = json!({ "host": host, "credentialChanged": secret.is_some() });
    call.audit(&mut tx, "connector.updated", id, metadata)
        .await?;
    tx.commit().await?;
    let saved = record(call, id).await?.ok_or_else(ApiError::not_found)?;
    ok(json!({ "connector": saved.dto(true) }))
}

/// Asks the source if its interval has passed; `false` when it had not.
async fn refresh(call: &Call, id: Uuid) -> Result<bool, Stop> {
    let project = call.project()?;
    let now = Utc::now();
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    // One statement takes the turn: nothing is held while the source is asked.
    let claim: Option<(String, Option<String>)> = sqlx::query_as(
        "UPDATE project_connectors SET attempted_at = $3 WHERE id = $1 AND project_id = $2 \
         AND (attempted_at IS NULL OR attempted_at <= $3 - make_interval(secs => min_interval_seconds)) \
         RETURNING url, secret",
    )
    .bind(id)
    .bind(project)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let Some((url, secret)) = claim else {
        return Ok(false);
    };
    let data = ask(call, &url, secret.as_deref(), &binding(project, id)).await;
    // Kept only if the address and credential are still those of the claim.
    let query = "UPDATE project_connectors SET \
         cached_data = CASE WHEN $5::jsonb IS NULL THEN cached_data ELSE $5 END, \
         last_success_at = CASE WHEN $5::jsonb IS NULL THEN last_success_at ELSE $6 END, \
         last_failure_at = CASE WHEN $5::jsonb IS NULL THEN $6 ELSE NULL END \
         WHERE id = $1 AND project_id = $2 AND url = $3 AND secret IS NOT DISTINCT FROM $4";
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    sqlx::query(query)
        .bind(id)
        .bind(project)
        .bind(url)
        .bind(secret)
        .bind(data.map(sqlx::types::Json))
        .bind(now)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

/// The object or list the source answers. A source that needs a credential is not asked without it.
async fn ask(call: &Call, url: &str, secret: Option<&str>, bound: &str) -> Option<Value> {
    let mut options = GetOptions {
        headers: vec![
            ("accept".into(), "application/json".into()),
            ("user-agent".into(), "centurion-connector".into()),
        ],
        ..GetOptions::default()
    };
    if let Some(sealed) = secret {
        let credential = open(call.env.connector_key.as_ref()?, sealed, bound)?;
        let header = ("authorization".into(), format!("Bearer {credential}"));
        options.secret_headers = vec![header];
    }
    let found = egress(call).get(url, options).await.ok()?;
    let data: Value = serde_json::from_slice(&found.body).ok()?;
    (data.is_object() || data.is_array()).then_some(data)
}

pub(super) async fn test(call: &Call) -> Result<Answer, Stop> {
    let current = owned(call).await?;
    let asked = refresh(call, current.id).await?;
    let saved = record(call, current.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let metadata = json!({ "asked": asked, "failed": saved.last_failure_at.is_some() });
    audit(call, "connector.tested", current.id, metadata).await?;
    let retry = if asked { None } else { saved.retry_at() };
    ok(json!({ "connector": saved.dto(true), "asked": asked, "retryAt": retry }))
}

/// The source of a binding `source:field.path`.
fn source_of(text: &str) -> Option<&str> {
    let text = requests::trimmed(text);
    if text.encode_utf16().count() > 200 {
        return None;
    }
    let (source, field) = text.split_once(':')?;
    let shape = Regex::new(
        r"\A[a-z][a-z0-9-]{0,39}:(?:[A-Za-z_][A-Za-z0-9_]{0,63}|[0-9]{1,4})(?:\.(?:[A-Za-z_][A-Za-z0-9_]{0,63}|[0-9]{1,4})){0,5}\z",
    )
    .ok()?;
    let forbidden = |name| matches!(name, "__proto__" | "prototype" | "constructor");
    (shape.is_match(text) && !field.split('.').any(forbidden)).then_some(source)
}

const BOUND: [&str; 8] = [
    "data-cn-bind",
    "data-cn-bind-title",
    "data-cn-bind-aria-label",
    "data-cn-bind-alt",
    "data-cn-bind-value",
    "data-cn-bind-max",
    "data-cn-bind-min",
    "data-cn-bind-datetime",
];

/// Adds the sources `html` binds, in the order they are written. `None` is a page too complex to read.
fn bound_sources(html: &str, into: &mut Vec<String>) -> Option<()> {
    if !html.contains(BOUND[0]) {
        return Some(());
    }
    let document = parse_document(html).ok()?;
    let mut found: Vec<String> = Vec::new();
    for at in document.descendants(ROOT) {
        for attr in document.attrs(at) {
            let binding = BOUND
                .contains(&attr.name.as_str())
                .then(|| source_of(&attr.value));
            if let Some(source) = binding.flatten() {
                if found.len() < MAX_SOURCES && !found.iter().any(|known| known == source) {
                    found.push(source.to_owned());
                }
            }
        }
    }
    for source in found {
        if !into.contains(&source) {
            into.push(source);
        }
    }
    Some(())
}

fn freshness(record: &Record) -> &'static str {
    if record.last_failure_at.is_some() {
        return "down";
    }
    // One interval of grace past the next refresh before a number is called old.
    let grace = i64::from(record.min_interval_seconds) * 2000;
    match record.last_success_at {
        Some(at) if (Utc::now() - at).num_milliseconds() <= grace => "updated",
        _ => "stale",
    }
}

/// The sources the screens of this revision bind, with what is known of each.
pub(super) async fn data(call: &Call, asked_to_refresh: bool) -> Result<Answer, Stop> {
    let design = call.design(Action::View).await?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let screens: Vec<String> = sqlx::query_scalar(
        r#"SELECT v.content
           FROM design_projects d
           JOIN design_revisions r ON r.design_id = d.id AND r.number = d.revision
           CROSS JOIN LATERAL jsonb_array_elements(r.files::jsonb) f
           JOIN design_file_versions v ON v.design_id = d.id AND v.path = f->>'path'
             AND v.version = (f->>'version')::int
           WHERE d.id = $1 AND v.path LIKE '%.html'
           ORDER BY v.path COLLATE "C""#,
    )
    .bind(design.id)
    .fetch_all(&mut *tx)
    .await?;
    drop(tx);
    let mut wanted = Vec::new();
    for screen in &screens {
        bound_sources(screen, &mut wanted).ok_or(Stop::Node)?;
    }
    if wanted.iter().any(|source| source == PROJECT_KEY) {
        return Err(Stop::Node);
    }
    let known = if wanted.is_empty() {
        Vec::new()
    } else {
        records(call).await?
    };
    let mut sources = Vec::new();
    let mut asked = false;
    let mut next: Option<String> = None;
    for key in wanted.iter().take(MAX_SOURCES) {
        let Some(found) = known.iter().find(|record| &record.key == key) else {
            sources
                .push(json!({ "key": key, "name": key, "freshness": "down", "fetchedAt": null }));
            continue;
        };
        if asked_to_refresh {
            asked |= refresh(call, found.id).await?;
        }
        let current = record(call, found.id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        if let Some(turn) = current.retry_at() {
            if next.as_ref().is_none_or(|next| turn < *next) {
                next = Some(turn);
            }
        }
        sources.push(json!({
            "key": key, "name": found.name, "freshness": freshness(&current),
            "fetchedAt": current.last_success_at.map(iso),
        }));
    }
    if asked_to_refresh && !sources.is_empty() {
        let metadata = json!({ "asked": asked });
        audit(call, "design.data_refreshed", design.id, metadata).await?;
    }
    // Only when a refresh asked no source at all: the interval of every one is still running.
    let retry = next.filter(|_| asked_to_refresh && !asked && !known.is_empty());
    ok(json!({ "sources": sources, "retryAt": retry }))
}

/// What a conversation may bind a board to, as `(key, name, status)`: never an address or a credential.
pub(super) async fn sources(call: &Call) -> Result<Vec<(String, String, &'static str)>, Stop> {
    Ok(records(call)
        .await?
        .into_iter()
        .map(|record| {
            let status = if record.last_failure_at.is_some() {
                "down"
            } else if record.last_success_at.is_some() {
                "ok"
            } else {
                "unknown"
            };
            (record.key, record.name, status)
        })
        .collect())
}

/// What a source answers now, asked if its interval allows: `(data, fetched_at, down)`. `None` when the
/// project has none of that key.
pub(super) async fn reading(
    call: &Call,
    key: &str,
) -> Result<Option<(Value, Option<String>, bool)>, Stop> {
    let found = records(call).await?.into_iter().find(|r| r.key == key);
    let Some(found) = found else {
        return Ok(None);
    };
    refresh(call, found.id).await?;
    let current = record(call, found.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    let mut tx = call.state.tenant(&call.access.org_id).await?;
    let data: Option<sqlx::types::Json<Value>> =
        sqlx::query_scalar("SELECT cached_data FROM project_connectors WHERE id = $1")
            .bind(found.id)
            .fetch_one(&mut *tx)
            .await?;
    Ok(Some((
        data.map_or(Value::Null, |data| data.0),
        current.last_success_at.map(iso),
        current.last_failure_at.is_some(),
    )))
}

#[cfg(test)]
mod tests {
    use super::{bound_sources, open, seal, source_key};

    #[test]
    fn a_secret_opens_only_where_it_was_sealed() {
        let key = [7; 32];
        let sealed = seal(&key, "token", "p:c").unwrap();
        assert_eq!(open(&key, &sealed, "p:c").as_deref(), Some("token"));
        assert_eq!(open(&key, &sealed, "p:other"), None);
        assert_eq!(open(&[8; 32], &sealed, "p:c"), None);
    }

    #[test]
    fn keys_and_bindings_are_read_as_node_reads_them() {
        assert_eq!(source_key("  Ventás 2026!"), Some("ventas-2026".into()));
        assert_eq!(source_key("123"), None);
        let mut found = Vec::new();
        let html = r#"<p data-cn-bind="ventas:total.a">x</p><i data-cn-bind-title="proyecto:nombre"></i>
            <i data-cn-bind="x:__proto__"></i><i data-cn-bind-href="y:z"></i>"#;
        bound_sources(html, &mut found).unwrap();
        assert_eq!(found, ["ventas", "proyecto"]);
    }
}
