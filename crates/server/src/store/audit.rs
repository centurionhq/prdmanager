//! `audit_log`, with the guard of `audit-metadata.ts`: no secret gets into the metadata.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};
use sqlx::PgConnection;
use uuid::Uuid;

use super::StoreError;

static SECRET_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)token|password|secret|cookie|authoriz[a-z]*|api[_-]?key").expect("fixed")
});
static SECRET_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?i:bearer)\s+\S+|^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$|^(?i:prdm_(pat|ci)_)",
    )
    .expect("fixed")
});

#[derive(Debug, Clone, Default)]
pub struct Entry {
    pub project_id: Option<Uuid>,
    pub actor_type: String,
    pub actor_id: String,
    pub action: String,
    pub target: String,
    pub metadata: Map<String, Value>,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
}

/// The path of the first key or value that looks like a secret.
fn secret_in(value: &Value, path: &str) -> Option<String> {
    match value {
        Value::String(text) => SECRET_VALUE.is_match(text).then(|| path.to_owned()),
        Value::Array(items) => items
            .iter()
            .enumerate()
            .find_map(|(i, item)| secret_in(item, &format!("{path}[{i}]"))),
        Value::Object(map) => secret_in_map(map, path),
        _ => None,
    }
}

fn secret_in_map(map: &Map<String, Value>, path: &str) -> Option<String> {
    map.iter().find_map(|(key, value)| {
        let path = if path.is_empty() {
            key.clone()
        } else {
            format!("{path}.{key}")
        };
        if SECRET_KEY.is_match(key) {
            Some(path)
        } else {
            secret_in(value, &path)
        }
    })
}

/// Appends one entry, in the transaction of what it records.
///
/// # Errors
/// If the metadata looks like it holds a secret, or the database fails.
pub async fn record(conn: &mut PgConnection, entry: &Entry) -> Result<(), StoreError> {
    refuse_secrets(&entry.metadata)?;
    sqlx::query(
        "INSERT INTO audit_log \
         (org_id, project_id, actor_type, actor_id, action, target, metadata, ip, user_agent) \
         VALUES (NULLIF(current_setting('app.org_id', true), ''), $1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(entry.project_id)
    .bind(&entry.actor_type)
    .bind(&entry.actor_id)
    .bind(&entry.action)
    .bind(&entry.target)
    .bind(sqlx::types::Json(&entry.metadata))
    .bind(&entry.ip)
    .bind(&entry.user_agent)
    .execute(conn)
    .await?;
    Ok(())
}

/// A row of `platform_audit_log`, which has no organization.
#[derive(Debug)]
pub struct PlatformEntry<'a> {
    pub actor_type: &'a str,
    pub actor_id: &'a str,
    pub action: &'a str,
    pub target: &'a str,
    pub metadata: Map<String, Value>,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
}

/// Appends one platform entry. No `RETURNING`: `prdm_app` may only insert.
///
/// # Errors
/// As [`record`].
pub async fn record_platform(
    db: impl sqlx::PgExecutor<'_>,
    entry: &PlatformEntry<'_>,
) -> Result<(), StoreError> {
    refuse_secrets(&entry.metadata)?;
    sqlx::query(
        "INSERT INTO platform_audit_log \
         (actor_type, actor_id, action, target, metadata, ip, user_agent) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(entry.actor_type)
    .bind(entry.actor_id)
    .bind(entry.action)
    .bind(entry.target)
    .bind(sqlx::types::Json(&entry.metadata))
    .bind(&entry.ip)
    .bind(&entry.user_agent)
    .execute(db)
    .await?;
    Ok(())
}

fn refuse_secrets(metadata: &Map<String, Value>) -> Result<(), StoreError> {
    match secret_in_map(metadata, "") {
        Some(path) => Err(StoreError::Refused(format!(
            "audit metadata at \"{path}\" looks like a secret and must not be logged"
        ))),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn refuses_what_looks_like_a_secret() {
        let path = |value: Value| secret_in_map(value.as_object().unwrap(), "");
        assert_eq!(path(json!({"a": {"apiKey": 1}})).unwrap(), "a.apiKey");
        assert_eq!(path(json!({"a": ["Bearer x"]})).unwrap(), "a[0]");
        assert_eq!(path(json!({"a": "prdm_ci_x"})).unwrap(), "a");
        assert_eq!(path(json!({"docId": "PRD-001", "sha": "abc1234"})), None);
    }
}
