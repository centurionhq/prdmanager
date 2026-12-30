//! For the gateway: its writes leave server-managed fields of an open document as a pending patch, and
//! this tells `prdm-collab` to take it. A call that fails costs nothing but time: the patch stays in
//! the database and is applied when the document is next loaded.

use std::time::Duration;

use reqwest::Url;
use serde_json::{json, Value};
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
            url: url.join("internal/").ok()?,
            secret: secret.to_owned(),
        })
    }

    async fn post(&self, path: &str, body: &Value) -> Result<reqwest::Response, reqwest::Error> {
        // The paths are constants of this file: joining one cannot fail.
        let url = self.url.join(path).unwrap_or_else(|_| self.url.clone());
        self.client
            .post(url)
            .bearer_auth(&self.secret)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body.to_string())
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
    }

    /// Asks `prdm-collab` about a document, or to change it (`collab/operations.rs`).
    ///
    /// # Errors
    /// If it cannot be reached or does not do it; a change that timed out may have been made.
    pub async fn operation(
        &self,
        org_id: &str,
        project: Uuid,
        document: Uuid,
        operation: &Value,
    ) -> Result<Value, reqwest::Error> {
        let body = json!({"orgId": org_id, "projectId": project, "documentId": document, "operation": operation});
        let bytes = self.post("operation", &body).await?.bytes().await?;
        Ok(serde_json::from_slice(&bytes).unwrap_or_default())
    }

    /// A stateless message to whoever has the document open. A failure is only logged.
    pub fn broadcast(&self, document: Uuid, message: &str) {
        let body = json!({"documentId": document, "message": message});
        self.send("broadcast", body, 1);
    }

    /// Closes the sockets of a document. If it is not heard, the revalidation of each minute does it.
    pub fn close_document(&self, document: Uuid) {
        self.send("close", json!({"documentId": document}), 3);
    }

    fn send(&self, path: &'static str, body: Value, attempts: u32) {
        let live = self.clone();
        tokio::spawn(async move {
            for attempt in 1..=attempts {
                match live.post(path, &body).await {
                    Ok(_) => return,
                    Err(error) if attempt == attempts => {
                        tracing::warn!(%error, path, "prdm-collab was not told");
                    }
                    Err(_) => tokio::time::sleep(Duration::from_millis(500)).await,
                }
            }
        });
    }

    pub async fn apply_patch(&self, org_id: &str, project: Uuid, document: Uuid) {
        let body = json!({"orgId": org_id, "projectId": project, "documentId": document});
        if let Err(error) = self.post("apply-patch", &body).await {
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
