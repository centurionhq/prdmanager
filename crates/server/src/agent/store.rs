//! What a turn reads and writes in Postgres: the quota, the conversation and who the person still is.

use std::sync::OnceLock;

use chrono::NaiveDate;
use prdm_agent::{
    FinishReason, Message, Quota, QuotaError, Role, StoreError, TokenBreakdown, ToolCall,
};
use serde_json::Value;
use sqlx::{types::Json, PgConnection, PgPool};
use uuid::Uuid;

use crate::{
    error::ApiError,
    permissions::ProjectRole,
    quotas::{self, Breakdown, Bucket, Limits, Refusal},
    store::tenant,
};

/// What of a conversation is read to be resent.
const HISTORY_LIMIT: i64 = 100;
/// The start of what is read moves in steps of this many messages: one that moved with every turn would
/// change the head of every call, and none of it would be read from the cache.
const HISTORY_STEP: i64 = 20;

/// Only a code: a database's message carries what was being written.
fn code(error: &sqlx::Error) -> StoreError {
    let code = error
        .as_database_error()
        .and_then(sqlx::error::DatabaseError::code);
    StoreError(code.map_or_else(|| "database".into(), std::borrow::Cow::into_owned))
}

fn count(tokens: u64) -> i64 {
    i64::try_from(tokens).unwrap_or(i64::MAX)
}

/// A token column is an `integer`.
fn column(tokens: Option<u64>) -> Option<i32> {
    tokens.map(|tokens| i32::try_from(tokens).unwrap_or(i32::MAX))
}

pub(super) struct DailyQuota {
    pub(super) pool: PgPool,
    pub(super) org: String,
    pub(super) limits: Limits,
    pub(super) day: NaiveDate,
}

impl Quota for DailyQuota {
    async fn reserve(&self, tokens: u64) -> Result<(), QuotaError> {
        let taken = quotas::reserve(
            &self.pool,
            &self.org,
            count(tokens),
            &self.limits,
            self.day,
            Bucket::Chat,
        )
        .await;
        match taken {
            Ok(Ok(())) => Ok(()),
            Ok(Err(Refusal::Org)) => Err(QuotaError::OrganizationExceeded),
            Ok(Err(Refusal::Global)) => Err(QuotaError::GlobalExceeded),
            Err(error) => {
                tracing::error!(
                    code = code(&error).0,
                    "the token quota could not be reserved"
                );
                Err(QuotaError::Unavailable)
            }
        }
    }

    async fn reconcile(
        &self,
        reserved: u64,
        actual: u64,
        breakdown: TokenBreakdown,
    ) -> Result<(), StoreError> {
        let breakdown = Breakdown {
            cache_hit: count(breakdown.cache_hit_tokens),
            cache_miss: count(breakdown.cache_miss_tokens),
            reasoning: count(breakdown.reasoning_tokens),
        };
        quotas::reconcile(
            &self.pool,
            &self.org,
            count(reserved),
            count(actual),
            self.day,
            Bucket::Chat,
            breakdown,
        )
        .await
        .map_err(|error| code(&error))
    }
}

/// The person's own conversation in the panel of one document.
pub(super) struct Transcript {
    pool: PgPool,
    org: String,
    conversation: OnceLock<Uuid>,
}

#[derive(sqlx::FromRow)]
struct Row {
    role: String,
    content: String,
    tool_calls: Option<Json<Vec<ToolCall>>>,
    tool_call_id: Option<String>,
    tool_name: Option<String>,
    reasoning_content: Option<String>,
    tool_ok: Option<bool>,
}

impl Transcript {
    pub(super) fn new(pool: PgPool, org: String) -> Self {
        Self {
            pool,
            org,
            conversation: OnceLock::new(),
        }
    }

    /// The transcript of a conversation already found.
    pub(super) fn of(pool: PgPool, org: String, conversation: Uuid) -> Self {
        Self {
            pool,
            org,
            conversation: OnceLock::from(conversation),
        }
    }

    /// The conversation, once [`Transcript::open`] found it.
    pub(super) fn conversation(&self) -> Option<Uuid> {
        self.conversation.get().copied()
    }

    /// Finds the conversation, or starts it, and returns what was said in it, oldest first.
    pub(super) async fn open(
        &self,
        project: &str,
        document: Uuid,
        owner: &str,
    ) -> Result<Vec<Message>, ApiError> {
        let mut tx = tenant(&self.pool, &self.org).await?;
        let found: Option<Uuid> = sqlx::query_scalar(
            "SELECT id FROM agent_conversations WHERE org_id = $1 AND document_id = $2 AND owner_id = $3 \
             AND origin = 'panel' ORDER BY created_at LIMIT 1",
        )
        .bind(&self.org)
        .bind(document)
        .bind(owner)
        .fetch_optional(&mut *tx)
        .await?;
        let id =
            match found {
                Some(id) => id,
                None => sqlx::query_scalar(
                    "INSERT INTO agent_conversations (org_id, project_id, document_id, owner_id) \
                     VALUES ($1, $2::uuid, $3, $4) RETURNING id",
                )
                .bind(&self.org)
                .bind(project)
                .bind(document)
                .bind(owner)
                .fetch_one(&mut *tx)
                .await?,
            };
        tx.commit().await?;
        let _ = self.conversation.set(id);
        self.history().await
    }

    /// What was said in the conversation, oldest first.
    pub(super) async fn history(&self) -> Result<Vec<Message>, ApiError> {
        let id = self
            .conversation()
            .ok_or_else(|| ApiError::internal("no conversation"))?;
        let mut tx = tenant(&self.pool, &self.org).await?;
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT role::text, content, tool_calls, tool_call_id, tool_name, reasoning_content, tool_ok \
             FROM agent_messages WHERE conversation_id = $1 AND seq > \
             (SELECT (greatest(coalesce(max(seq), 0) - $2, 0) + $3 - 1) / $3 * $3 \
              FROM agent_messages WHERE conversation_id = $1) ORDER BY seq",
        )
        .bind(id)
        .bind(HISTORY_LIMIT)
        .bind(HISTORY_STEP)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        rows.into_iter()
            // A result whose call was left out is refused by the provider.
            .skip_while(|row| row.role == "tool")
            .map(|row| {
                let role: Role =
                    serde_json::from_value(Value::String(row.role)).map_err(ApiError::internal)?;
                let mut message = Message::new(role, row.content);
                message.tool_calls = row.tool_calls.map_or_default(|calls| calls.0);
                message.tool_call_id = row.tool_call_id;
                message.name = row.tool_name;
                message.reasoning_content = row.reasoning_content;
                message.tool_ok = row.tool_ok;
                Ok(message)
            })
            .collect()
    }

    async fn insert(
        &self,
        conn: &mut PgConnection,
        conversation: Uuid,
        messages: &[Message],
        finish: Option<FinishReason>,
    ) -> Result<(), sqlx::Error> {
        let first: i32 = sqlx::query_scalar(
            "SELECT coalesce(max(seq), 0) + 1 FROM agent_messages WHERE conversation_id = $1",
        )
        .bind(conversation)
        .fetch_one(&mut *conn)
        .await?;
        let finish = finish
            .and_then(|finish| serde_json::to_value(finish).ok())
            .and_then(|finish| finish.as_str().map(str::to_owned));
        for (index, (seq, message)) in (first..).zip(messages).enumerate() {
            let usage = message.usage.as_ref();
            sqlx::query(
                "INSERT INTO agent_messages (org_id, conversation_id, seq, role, content, tool_calls, tool_call_id, \
                 tool_name, prompt_tokens, completion_tokens, total_tokens, model, tool_ok, finish_reason, \
                 reasoning_content, cache_hit_tokens, cache_miss_tokens, reasoning_tokens) \
                 VALUES ($1, $2, $3, $4::agent_message_role, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)",
            )
            .bind(&self.org)
            .bind(conversation)
            .bind(seq)
            .bind(serde_json::to_value(message.role).ok().and_then(|role| role.as_str().map(str::to_owned)))
            .bind(&message.content)
            .bind((!message.tool_calls.is_empty()).then_some(Json(&message.tool_calls)))
            .bind(&message.tool_call_id)
            .bind(&message.name)
            .bind(column(usage.map(|u| u.prompt_tokens)))
            .bind(column(usage.map(|u| u.completion_tokens)))
            .bind(column(usage.map(|u| u.total_tokens)))
            .bind(&message.model)
            .bind(message.tool_ok)
            // How the turn ended rides on its last message: the table is append-only.
            .bind(finish.as_ref().filter(|_| index + 1 == messages.len()))
            .bind(&message.reasoning_content)
            .bind(column(usage.and_then(|u| u.cache_hit_tokens)))
            .bind(column(usage.and_then(|u| u.cache_miss_tokens)))
            .bind(column(usage.and_then(|u| u.reasoning_tokens)))
            .execute(&mut *conn)
            .await?;
        }
        Ok(())
    }

    /// So that a list of conversations sorts by what was last said. A failure changes nothing else.
    pub(super) async fn touch(&self) {
        let Some(id) = self.conversation() else {
            return;
        };
        let touched = async {
            let mut tx = tenant(&self.pool, &self.org).await?;
            sqlx::query("UPDATE agent_conversations SET updated_at = now() WHERE id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await
        };
        if let Err(error) = touched.await {
            tracing::warn!(
                code = code(&error).0,
                "the conversation could not be touched"
            );
        }
    }
}

impl prdm_agent::Transcript for Transcript {
    async fn append(
        &self,
        messages: &[Message],
        finish_reason: Option<FinishReason>,
    ) -> Result<(), StoreError> {
        let Some(conversation) = self.conversation() else {
            return Err(StoreError("no_conversation".into()));
        };
        let saved = async {
            let mut tx = tenant(&self.pool, &self.org).await?;
            self.insert(&mut tx, conversation, messages, finish_reason)
                .await?;
            tx.commit().await
        };
        saved.await.map_err(|error| code(&error))
    }
}

/// The role the person has in the project right now; `None` if they see it no more.
pub(super) async fn role(
    pool: &PgPool,
    org: &str,
    project: &str,
    user: &str,
) -> Result<Option<ProjectRole>, sqlx::Error> {
    let mut tx = tenant(pool, org).await?;
    let found: Option<(String, Option<String>)> = sqlx::query_as(
        r#"SELECT m."role", pm.role::text FROM "member" m
           LEFT JOIN project_members pm
             ON pm.project_id = $2::uuid AND pm.org_id = m."organizationId" AND pm.user_id = m."userId"
           WHERE m."organizationId" = $1 AND m."userId" = $3"#,
    )
    .bind(org)
    .bind(project)
    .bind(user)
    .fetch_optional(&mut *tx)
    .await?;
    Ok(found.and_then(|(org_role, project_role)| {
        if org_role == "owner" || org_role == "admin" {
            Some(ProjectRole::Admin)
        } else {
            project_role.as_deref().and_then(ProjectRole::parse)
        }
    }))
}
