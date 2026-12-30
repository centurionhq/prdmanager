//! What a live document reads and writes. Every write runs under the owner of migration 0113: the
//! Node server writes the same columns, and only one of the two may.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde_json::{Map, Value};
use sqlx::{types::Json, PgConnection, PgPool, Postgres, Transaction};

use super::{operations::Recorded, permissions::Grant};
use crate::store::{audit, lock_document, tenant, StoreError};

/// Fails the transaction unless the Rust server owns the collaboration; the owner cannot change until
/// it ends. Call it first in a transaction that writes `doc_updates`, `working_state`,
/// `last_validation` or clears `pending_editable_patch`.
///
/// # Errors
/// If Node owns it, or the database fails.
pub async fn assert_rust_owner(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT collab_assert_owner('rust')")
        .execute(conn)
        .await?;
    Ok(())
}

/// For a write that only leaves work for the owner (the pending patch): either server may, and the
/// owner cannot change until the transaction ends.
///
/// # Errors
/// If the database fails.
pub async fn lock_owner(conn: &mut PgConnection) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT collab_lock_owner()")
        .execute(conn)
        .await?;
    Ok(())
}

/// What a document is loaded from.
#[derive(Debug, Default)]
pub struct Stored {
    /// `documents.working_state`.
    pub snapshot: Option<Vec<u8>>,
    /// The updates after the snapshot, in order.
    pub tail: Vec<Vec<u8>>,
    /// The highest `seq` of the document.
    pub seq: i32,
    pub pending_patch: Option<Map<String, Value>>,
    /// The latest version and the path it is parsed with, only for a document nobody ever wrote to.
    pub seed: Option<(String, String)>,
    /// `doc_client_bindings`: the user each client id belongs to.
    pub bindings: HashMap<u64, String>,
}

/// `working_state`, `snapshot_seq`, `pending_editable_patch` and `source_path`.
type Row = (Option<Vec<u8>>, i32, Option<Json<Value>>, String);

/// An agent writing for a person.
#[derive(Debug, Clone)]
pub struct Agent {
    pub agent_id: String,
    pub on_behalf_of: String,
}

/// A row of `doc_updates`, before it has a `seq`.
#[derive(Debug)]
pub struct NewUpdate {
    /// `None` for an agent's and the server's own.
    pub user_id: Option<String>,
    pub agent: Option<Agent>,
    pub connection_id: Option<String>,
    pub update: Vec<u8>,
    /// `(client, from, to)`.
    pub structs: Vec<(u64, u32, u32)>,
    /// `(client, clock, len)`.
    pub deletes: Vec<(u64, u32, u32)>,
}

impl NewUpdate {
    fn struct_ranges(&self) -> Value {
        self.structs
            .iter()
            .map(
                |&(client, from, to)| serde_json::json!({"client": client, "from": from, "to": to}),
            )
            .collect()
    }

    fn delete_ranges(&self) -> Value {
        self.deletes
            .iter()
            .map(|&(client, clock, len)| {
                serde_json::json!({"client": client, "clock": clock, "len": len})
            })
            .collect()
    }
}

/// The transaction of [`PgStore::load`]: what the load writes commits with it.
pub struct Loading(Transaction<'static, Postgres>);

#[derive(Debug, Clone)]
pub struct PgStore {
    pool: PgPool,
}

impl PgStore {
    /// `pool` must connect as `prdm_app`.
    #[must_use]
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    #[must_use]
    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    /// Reads a document and keeps its row and its updates still until [`PgStore::loaded`].
    ///
    /// # Errors
    /// If the document is gone, Node owns the collaboration or the database fails.
    pub async fn load(&self, grant: &Grant) -> Result<(Loading, Stored), StoreError> {
        let document = grant.name.document;
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        assert_rust_owner(&mut tx).await?;
        lock_document(&mut tx, document).await?;
        let (snapshot, snapshot_seq, patch, source_path): Row = sqlx::query_as(
            "SELECT working_state, snapshot_seq, pending_editable_patch, source_path \
             FROM documents WHERE id = $1 AND project_id = $2 FOR UPDATE",
        )
        .bind(document)
        .bind(grant.name.project)
        .fetch_one(&mut *tx)
        .await?;
        let tail: Vec<Vec<u8>> = sqlx::query_scalar(
            "SELECT \"update\" FROM doc_updates WHERE document_id = $1 AND seq > $2 ORDER BY seq",
        )
        .bind(document)
        .bind(snapshot_seq)
        .fetch_all(&mut *tx)
        .await?;
        let seq = last_seq(&mut tx, grant).await?;
        let bindings: Vec<(String, String)> = sqlx::query_as(
            "SELECT client_id, user_id FROM doc_client_bindings WHERE document_id = $1",
        )
        .bind(document)
        .fetch_all(&mut *tx)
        .await?;
        let seed = if snapshot.is_none() && tail.is_empty() {
            sqlx::query_scalar::<_, String>(
                "SELECT rendered_markdown FROM document_versions WHERE document_id = $1 \
                 ORDER BY version_no DESC LIMIT 1",
            )
            .bind(document)
            .fetch_optional(&mut *tx)
            .await?
            .map(|markdown| (markdown, source_path))
        } else {
            None
        };
        let stored = Stored {
            snapshot,
            tail,
            seq,
            pending_patch: match patch {
                Some(Json(Value::Object(patch))) => Some(patch),
                _ => None,
            },
            seed,
            bindings: bindings
                .into_iter()
                .filter_map(|(client, user)| Some((client.parse().ok()?, user)))
                .collect(),
        };
        Ok((Loading(tx), stored))
    }

    /// Stores what the server itself changed while loading, and clears the pending patch it applied.
    /// Returns the new highest `seq`.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn loaded(
        &self,
        loading: Loading,
        grant: &Grant,
        seq: i32,
        updates: &[NewUpdate],
        clear_patch: bool,
    ) -> Result<i32, StoreError> {
        let Loading(mut tx) = loading;
        let seq = insert(&mut tx, grant, seq, updates).await?;
        if clear_patch {
            sqlx::query("UPDATE documents SET pending_editable_patch = NULL WHERE id = $1")
                .bind(grant.name.document)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(seq)
    }

    /// The patch a write of the engine left waiting on a document already loaded, to be applied and
    /// given to [`PgStore::loaded`]. `None` when there is none.
    ///
    /// # Errors
    /// If someone else wrote to the document, Node owns the collaboration or the database fails.
    pub async fn pending_patch(
        &self,
        grant: &Grant,
        applied: i32,
    ) -> Result<Option<(Loading, Map<String, Value>)>, StoreError> {
        let document = grant.name.document;
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        assert_rust_owner(&mut tx).await?;
        lock_document(&mut tx, document).await?;
        let patch: Option<Json<Value>> = sqlx::query_scalar(
            "SELECT pending_editable_patch FROM documents WHERE id = $1 FOR UPDATE",
        )
        .bind(document)
        .fetch_one(&mut *tx)
        .await?;
        let Some(Json(Value::Object(patch))) = patch else {
            return Ok(None);
        };
        if last_seq(&mut tx, grant).await? != applied {
            return Err(written_elsewhere());
        }
        Ok(Some((Loading(tx), patch)))
    }

    /// [`PgStore::append`] for a write the Node server or an agent makes: as there, the document does
    /// not have to be open to its readers.
    ///
    /// # Errors
    /// As [`PgStore::append`].
    pub async fn append_server(
        &self,
        grant: &Grant,
        applied: i32,
        update: NewUpdate,
    ) -> Result<i32, StoreError> {
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        assert_rust_owner(&mut tx).await?;
        lock_document(&mut tx, grant.name.document).await?;
        if last_seq(&mut tx, grant).await? != applied {
            return Err(written_elsewhere());
        }
        let seq = insert(&mut tx, grant, applied, &[update]).await?;
        tx.commit().await?;
        Ok(seq)
    }

    /// Durable before it returns. `applied` is the highest `seq` the caller's copy holds. Returns the
    /// new one.
    ///
    /// # Errors
    /// If the document no longer takes writes, someone else wrote to it, Node owns the collaboration
    /// or the database fails. Nothing was stored.
    pub async fn append(
        &self,
        grant: &Grant,
        applied: i32,
        updates: &[NewUpdate],
    ) -> Result<i32, StoreError> {
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        assert_rust_owner(&mut tx).await?;
        lock_document(&mut tx, grant.name.document).await?;
        // The permission of a socket is looked at again only now and then: an archive is at once.
        let open: bool = sqlx::query_scalar(
            "SELECT origin <> 'generated' AND workflow_state <> 'archived' FROM documents \
             WHERE id = $1",
        )
        .bind(grant.name.document)
        .fetch_one(&mut *tx)
        .await?;
        if !open {
            return Err(StoreError::Refused("the document is read only".into()));
        }
        if last_seq(&mut tx, grant).await? != applied {
            return Err(written_elsewhere());
        }
        let seq = insert(&mut tx, grant, applied, updates).await?;
        tx.commit().await?;
        Ok(seq)
    }

    /// `seq` is the last update `state` holds.
    ///
    /// # Errors
    /// If Node owns the collaboration or the database fails.
    pub async fn save_snapshot(
        &self,
        grant: &Grant,
        state: &[u8],
        seq: i32,
    ) -> Result<(), StoreError> {
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        assert_rust_owner(&mut tx).await?;
        sqlx::query(
            "UPDATE documents SET working_state = $2, snapshot_seq = $3, updated_at = now() \
             WHERE id = $1",
        )
        .bind(grant.name.document)
        .bind(state)
        .bind(seq)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// # Errors
    /// If Node owns the collaboration or the database fails.
    pub async fn save_validation(&self, grant: &Grant, issues: &Value) -> Result<(), StoreError> {
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        assert_rust_owner(&mut tx).await?;
        sqlx::query("UPDATE documents SET last_validation = $2 WHERE id = $1")
            .bind(grant.name.document)
            .bind(Json(issues))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Every row of `doc_updates`, oldest first, without the updates themselves.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn recorded(&self, grant: &Grant) -> Result<Vec<Recorded>, StoreError> {
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        let rows: Vec<RecordedRow> = sqlx::query_as(
            "SELECT struct_ranges, delete_ranges, actor_kind::text, user_id, on_behalf_of, \
             agent_id, received_at FROM doc_updates WHERE document_id = $1 ORDER BY seq",
        )
        .bind(grant.name.document)
        .fetch_all(&mut *tx)
        .await?;
        Ok(rows.into_iter().map(recorded).collect())
    }

    /// One entry of the audit log about what a user sent.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn audit(
        &self,
        grant: &Grant,
        user_id: &str,
        action: &str,
        metadata: Map<String, Value>,
    ) -> Result<(), StoreError> {
        let mut tx = tenant(&self.pool, &grant.org_id).await?;
        audit::record(
            &mut tx,
            &audit::Entry {
                project_id: Some(grant.name.project),
                actor_type: "user".into(),
                actor_id: user_id.into(),
                action: action.into(),
                target: grant.name.document.to_string(),
                metadata,
                ..audit::Entry::default()
            },
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
}

type RecordedRow = (
    Json<Value>,
    Json<Value>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    DateTime<Utc>,
);

fn recorded(row: RecordedRow) -> Recorded {
    let (Json(structs), Json(deletes), actor_kind, user_id, on_behalf_of, agent_id, received_at) =
        row;
    Recorded {
        structs: ranges(&structs, ["client", "from", "to"]),
        deletes: ranges(&deletes, ["client", "clock", "len"]),
        actor_kind,
        user_id,
        on_behalf_of,
        agent_id,
        received_at,
    }
}

fn ranges(value: &Value, [client, first, second]: [&str; 3]) -> Vec<(u64, u32, u32)> {
    let number = |range: &Value, key| range.get(key)?.as_u64();
    let clock = |range: &Value, key| u32::try_from(number(range, key)?).ok();
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|range| {
            Some((
                number(range, client)?,
                clock(range, first)?,
                clock(range, second)?,
            ))
        })
        .collect()
}

fn written_elsewhere() -> StoreError {
    StoreError::Refused("the document was written to from elsewhere".into())
}

async fn last_seq(conn: &mut PgConnection, grant: &Grant) -> Result<i32, sqlx::Error> {
    sqlx::query_scalar("SELECT coalesce(max(seq), 0) FROM doc_updates WHERE document_id = $1")
        .bind(grant.name.document)
        .fetch_one(conn)
        .await
}

/// The rows of `doc-update-writer.ts`, and the bindings of the users that wrote them.
async fn insert(
    conn: &mut PgConnection,
    grant: &Grant,
    mut seq: i32,
    updates: &[NewUpdate],
) -> Result<i32, sqlx::Error> {
    for row in updates {
        seq += 1;
        let actor = match (&row.user_id, &row.agent) {
            (Some(_), _) => "user",
            (None, Some(_)) => "agent",
            (None, None) => "system",
        };
        sqlx::query(
            "INSERT INTO doc_updates (org_id, document_id, seq, actor_kind, user_id, connection_id, \
             \"update\", struct_ranges, delete_ranges, agent_id, on_behalf_of) \
             VALUES ($1, $2, $3, $4::doc_update_actor_kind, $5, $6, $7, $8, $9, $10, $11)",
        )
        .bind(&grant.org_id)
        .bind(grant.name.document)
        .bind(seq)
        .bind(actor)
        .bind(&row.user_id)
        .bind(&row.connection_id)
        .bind(&row.update)
        .bind(Json(row.struct_ranges()))
        .bind(Json(row.delete_ranges()))
        .bind(row.agent.as_ref().map(|agent| &agent.agent_id))
        .bind(row.agent.as_ref().map(|agent| &agent.on_behalf_of))
        .execute(&mut *conn)
        .await?;
        let Some(user) = &row.user_id else {
            continue;
        };
        for (client, _, _) in &row.structs {
            sqlx::query(
                "INSERT INTO doc_client_bindings (document_id, org_id, client_id, user_id, actor_kind) \
                 VALUES ($1, $2, $3, $4, 'user') ON CONFLICT (document_id, client_id) DO NOTHING",
            )
            .bind(grant.name.document)
            .bind(&grant.org_id)
            .bind(client.to_string())
            .bind(user)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(seq)
}
