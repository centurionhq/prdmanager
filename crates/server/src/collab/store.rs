//! What a live document reads and writes. Every write runs under the owner of migration 0113: the
//! Node server writes the same columns, and only one of the two may.

use std::future::Future;

use serde_json::{Map, Value};
use sqlx::PgConnection;

use super::permissions::Grant;
use crate::store::StoreError;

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
    pub pending_patch: Option<Map<String, Value>>,
}

/// A row of `doc_updates`, before it has a `seq`.
#[derive(Debug)]
pub struct NewUpdate {
    /// `None` for the server's own.
    pub user_id: Option<String>,
    pub connection_id: Option<String>,
    pub update: Vec<u8>,
    pub struct_ranges: Value,
    pub delete_ranges: Value,
}

pub trait CollabStore: Send + Sync + 'static {
    fn load(&self, document: &Grant) -> impl Future<Output = Result<Stored, StoreError>> + Send;
    /// Durable before it returns: nothing is broadcast until then.
    fn append(
        &self,
        document: &Grant,
        updates: Vec<NewUpdate>,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;
    fn save_snapshot(
        &self,
        document: &Grant,
        state: Vec<u8>,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;
    fn save_validation(
        &self,
        document: &Grant,
        issues: Value,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;
    fn clear_pending_patch(
        &self,
        document: &Grant,
    ) -> impl Future<Output = Result<(), StoreError>> + Send;
}
