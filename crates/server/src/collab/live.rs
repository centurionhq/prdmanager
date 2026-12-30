//! For the gateway: its writes leave server-managed fields of an open document as a pending patch, and
//! this tells `prdm-collab` to take it. A call that fails costs nothing but time: the patch stays in
//! the database and is applied when the document is next loaded.

use std::time::Duration;

use reqwest::Url;
use serde_json::json;
use sqlx::PgConnection;
use uuid::Uuid;

/// Where the internal API of `prdm-collab` is. It holds a secret: no `Debug`.
#[derive(Clone)]
pub struct LiveDocs {
    client: reqwest::Client,
    url: Url,
    secret: String,
}

impl LiveDocs {
    /// `url` is a loopback origin.
    #[must_use]
    pub fn new(url: &Url, secret: &str) -> Option<Self> {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .tls_certs_only([])
            .timeout(Duration::from_secs(10))
            .build()
            .ok()?;
        Some(Self {
            client,
            url: url.join("internal/apply-patch").ok()?,
            secret: secret.to_owned(),
        })
    }

    pub async fn apply_patch(&self, org_id: &str, project: Uuid, document: Uuid) {
        let body = json!({"orgId": org_id, "projectId": project, "documentId": document});
        let sent = self
            .client
            .post(self.url.clone())
            .bearer_auth(&self.secret)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await
            .and_then(reqwest::Response::error_for_status);
        if let Err(error) = sent {
            tracing::warn!(%document, %error, "the live document was not told of its patch");
        }
    }
}

/// Whether this server may finish a write that reaches documents with a working copy: there is a
/// `prdm-collab` to tell and Rust owns the collaboration, which cannot change until the transaction
/// ends.
///
/// # Errors
/// If the database fails.
pub async fn takes_over(
    conn: &mut PgConnection,
    live: Option<&LiveDocs>,
) -> Result<bool, sqlx::Error> {
    if live.is_none() {
        return Ok(false);
    }
    let owner: String = sqlx::query_scalar("SELECT collab_lock_owner()")
        .fetch_one(conn)
        .await?;
    Ok(owner == "rust")
}
