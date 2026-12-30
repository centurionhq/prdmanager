//! `prdm-server migrate [--status]`: applies `packages/db/migrations` as `drizzle-kit migrate` does,
//! with the same bookkeeping (`drizzle.__drizzle_migrations`), so a database migrated by one is
//! understood by the other. Pending is every entry of the journal newer than the newest one recorded;
//! all of them are applied in one transaction. Needs the owner of the schema.
//!
//! A database with nothing recorded is a new installation of this server: it also makes Rust the owner of the
//! collaborative state (the migrations leave it to Node). One that was ever migrated keeps the owner it has.

use std::fmt::Write as _;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{Connection, PgConnection};

use super::Result;

const JOURNAL: &str = include_str!("../../../../packages/db/migrations/meta/_journal.json");
const FILES: &[(&str, &str)] = include!(concat!(env!("OUT_DIR"), "/migrations.rs"));
/// What separates the statements of a file.
const BREAKPOINT: &str = "--> statement-breakpoint";

#[derive(Debug, Deserialize)]
struct Journal {
    entries: Vec<Entry>,
}

#[derive(Debug, Deserialize)]
struct Entry {
    /// When it was generated, in milliseconds; what orders it against the database.
    when: i64,
    tag: String,
}

/// One entry of the journal with its SQL.
#[derive(Debug)]
pub struct Migration {
    pub tag: String,
    pub when: i64,
    pub sql: &'static str,
}

impl Migration {
    /// What drizzle records: the SHA-256 of the whole file, in hex.
    #[must_use]
    pub fn hash(&self) -> String {
        let mut hex = String::with_capacity(64);
        for byte in Sha256::digest(self.sql.as_bytes()) {
            // A `String` takes every write.
            let _ = write!(hex, "{byte:02x}");
        }
        hex
    }
}

/// The migrations built into this binary, in the order of the journal.
///
/// # Errors
/// If the journal does not parse or names a file that is not there.
pub fn migrations() -> Result<Vec<Migration>> {
    let journal: Journal = serde_json::from_str(JOURNAL)?;
    journal
        .entries
        .into_iter()
        .map(|Entry { when, tag }| {
            let (_, sql) = FILES
                .iter()
                .find(|(file, _)| *file == tag)
                .ok_or_else(|| format!("no file {tag}.sql in the migrations"))?;
            Ok(Migration { tag, when, sql })
        })
        .collect()
}

/// Applies what is pending, or with `dry` only says what is. Returns the tags.
///
/// # Errors
/// If the database fails; nothing was applied then.
pub async fn migrate(conn: &mut PgConnection, dry: bool) -> Result<Vec<String>> {
    let migrations = migrations()?;
    let mut tx = conn.begin().await?;
    // Drizzle takes no lock: this one only keeps two runs of this command apart.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('prdm:migrate', 0))")
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(
        "CREATE SCHEMA IF NOT EXISTS drizzle; \
         CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations \
         (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)",
    )
    .execute(&mut *tx)
    .await?;
    let last: Option<i64> = sqlx::query_scalar(
        "SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at DESC LIMIT 1",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let mut applied = Vec::new();
    for migration in migrations {
        if last.is_some_and(|last| last >= migration.when) {
            continue;
        }
        if !dry {
            for statement in migration.sql.split(BREAKPOINT) {
                sqlx::raw_sql(statement)
                    .execute(&mut *tx)
                    .await
                    .map_err(|error| format!("{}: {error}", migration.tag))?;
            }
            sqlx::query(
                "INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)",
            )
            .bind(migration.hash())
            .bind(migration.when)
            .execute(&mut *tx)
            .await?;
        }
        applied.push(migration.tag);
    }
    if !dry && last.is_none() {
        sqlx::query("SELECT collab_switch_owner('rust')")
            .execute(&mut *tx)
            .await?;
    }
    if dry {
        tx.rollback().await?;
    } else {
        tx.commit().await?;
    }
    Ok(applied)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_file_is_in_the_journal_and_each_entry_is_newer_than_the_one_before() {
        let migrations = migrations().unwrap();
        assert_eq!(migrations.len(), FILES.len());
        assert!(migrations
            .windows(2)
            .all(|pair| pair[0].when < pair[1].when));
    }
}
