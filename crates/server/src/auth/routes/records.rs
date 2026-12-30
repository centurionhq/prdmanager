//! The `user` and `session` rows, and the JSON better-auth makes of them.

use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use sqlx::PgExecutor;

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub(super) struct User {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) email: String,
    email_verified: bool,
    image: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    pub(super) two_factor_enabled: Option<bool>,
}

#[derive(Debug, Clone, sqlx::FromRow)]
#[sqlx(rename_all = "camelCase")]
pub(super) struct SessionRow {
    pub(super) id: String,
    pub(super) token: String,
    pub(super) user_id: String,
    expires_at: DateTime<Utc>,
    pub(super) created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    pub(super) ip_address: Option<String>,
    pub(super) user_agent: Option<String>,
    pub(super) active_organization_id: Option<String>,
}

/// `toISOString`.
fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

impl User {
    pub(super) fn json(&self) -> Value {
        json!({
            "name": self.name,
            "email": self.email,
            "emailVerified": self.email_verified,
            "image": self.image,
            "createdAt": iso(self.created_at),
            "updatedAt": iso(self.updated_at),
            "twoFactorEnabled": self.two_factor_enabled,
            "id": self.id,
        })
    }

    pub(super) async fn by_id(db: impl PgExecutor<'_>, id: &str) -> sqlx::Result<Option<Self>> {
        sqlx::query_as(r#"SELECT * FROM "user" WHERE "id" = $1"#)
            .bind(id)
            .fetch_optional(db)
            .await
    }

    pub(super) async fn by_email(
        db: impl PgExecutor<'_>,
        email: &str,
    ) -> sqlx::Result<Option<Self>> {
        sqlx::query_as(r#"SELECT * FROM "user" WHERE "email" = $1"#)
            .bind(email.to_lowercase())
            .fetch_optional(db)
            .await
    }
}

impl SessionRow {
    pub(super) fn json(&self) -> Value {
        json!({
            "expiresAt": iso(self.expires_at),
            "token": self.token,
            "createdAt": iso(self.created_at),
            "updatedAt": iso(self.updated_at),
            "ipAddress": self.ip_address,
            "userAgent": self.user_agent,
            "userId": self.user_id,
            "activeOrganizationId": self.active_organization_id,
            "id": self.id,
        })
    }

    pub(super) async fn by_token(
        db: impl PgExecutor<'_>,
        token: &str,
    ) -> sqlx::Result<Option<Self>> {
        sqlx::query_as(r#"SELECT * FROM "session" WHERE "token" = $1"#)
            .bind(token)
            .fetch_optional(db)
            .await
    }

    /// The live sessions of a user, as many as better-auth lists.
    pub(super) async fn active(db: impl PgExecutor<'_>, user_id: &str) -> sqlx::Result<Vec<Self>> {
        sqlx::query_as(
            r#"SELECT * FROM "session" WHERE "userId" = $1 AND "expiresAt" > now() LIMIT 100"#,
        )
        .bind(user_id)
        .fetch_all(db)
        .await
    }
}

/// The stored password of the user's email and password account.
pub(super) async fn password_of(
    db: impl PgExecutor<'_>,
    user_id: &str,
) -> sqlx::Result<Option<String>> {
    let stored: Option<Option<String>> = sqlx::query_scalar(
        r#"SELECT "password" FROM "account" WHERE "userId" = $1 AND "providerId" = 'credential'"#,
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(stored.flatten())
}
