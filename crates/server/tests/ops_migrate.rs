//! `prdm-server migrate` against the bookkeeping of drizzle. Needs a throwaway Postgres, see
//! `tests/auth.rs`.

use std::{str::FromStr, time::SystemTime};

use prdm_server::ops::migrate::{migrate, migrations};
use sqlx::{postgres::PgConnectOptions, Connection, PgConnection};

#[tokio::test]
#[ignore = "needs a throwaway Postgres"]
async fn applies_only_what_is_newer_than_the_last_recorded_and_records_it_as_drizzle_does() {
    let owner = PgConnectOptions::from_str(&std::env::var("PRDM_TEST_OWNER_URL").unwrap()).unwrap();
    let run = std::env::var("PRDM_TEST_RUN").unwrap_or_default();
    let name = format!(
        "rusttest_{run}_migrate_{}",
        SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos()
    );
    let mut admin = PgConnection::connect_with(&owner).await.unwrap();
    sqlx::raw_sql(&format!("CREATE DATABASE {name}"))
        .execute(&mut admin)
        .await
        .unwrap();
    let mut db = PgConnection::connect_with(&owner.database(&name))
        .await
        .unwrap();
    let all = migrations().unwrap();

    assert_eq!(migrate(&mut db, true).await.unwrap().len(), all.len());
    assert_eq!(migrate(&mut db, false).await.unwrap().len(), all.len());
    let recorded: Vec<(String, i64)> = sqlx::query_as(
        "SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at",
    )
    .fetch_all(&mut db)
    .await
    .unwrap();
    let expected: Vec<_> = all.iter().map(|m| (m.hash(), m.when)).collect();
    assert_eq!(recorded, expected);

    // A new installation is Rust's; an owner chosen later survives the next `migrate`.
    let owner_of = "SELECT owner FROM collab_owner";
    let fresh: String = sqlx::query_scalar(owner_of)
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(fresh, "rust");
    sqlx::query("SELECT collab_switch_owner('node')")
        .execute(&mut db)
        .await
        .unwrap();
    assert!(migrate(&mut db, false).await.unwrap().is_empty());
    let kept: String = sqlx::query_scalar(owner_of)
        .fetch_one(&mut db)
        .await
        .unwrap();
    assert_eq!(kept, "node");

    // The last one as if it had never run.
    let last = all.last().unwrap();
    sqlx::raw_sql(
        "DELETE FROM drizzle.__drizzle_migrations WHERE created_at = \
         (SELECT max(created_at) FROM drizzle.__drizzle_migrations)",
    )
    .execute(&mut db)
    .await
    .unwrap();
    assert_eq!(
        migrate(&mut db, true).await.unwrap(),
        std::slice::from_ref(&last.tag)
    );
}
