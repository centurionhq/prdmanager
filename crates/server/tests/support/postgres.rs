//! A throwaway database: see the top of `tests/auth.rs` for the variables.
#![allow(dead_code)]

use std::{path::Path, str::FromStr, time::SystemTime};

use sqlx::{postgres::PgConnectOptions, Connection, PgConnection, PgPool};

/// A new database with the schema and `seed`; returns a pool on it as `prdm_app`.
pub async fn database(seed: &str) -> PgPool {
    database_with_url(seed).await.0
}

/// [`database`], and the `prdm_app` URL of the database it made.
pub async fn database_with_url(seed: &str) -> (PgPool, String) {
    let url = |name: &str| {
        let value = std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
        PgConnectOptions::from_str(&value).unwrap()
    };
    let (owner, app) = (url("PRDM_TEST_OWNER_URL"), url("PRDM_TEST_APP_URL"));
    let nanos = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
    // `scripts/run-rust-db-tests.mjs` drops the databases of its run by this name.
    let run = std::env::var("PRDM_TEST_RUN").unwrap_or_default();
    let name = format!("rusttest_{run}_{nanos}");

    let mut admin = PgConnection::connect_with(&owner).await.unwrap();
    sqlx::raw_sql(&format!("CREATE DATABASE {name}"))
        .execute(&mut admin)
        .await
        .unwrap();
    let mut db = PgConnection::connect_with(&owner.database(&name))
        .await
        .unwrap();
    sqlx::raw_sql(&format!(
        "GRANT CONNECT ON DATABASE {name} TO prdm_app; GRANT USAGE ON SCHEMA public TO prdm_app"
    ))
    .execute(&mut db)
    .await
    .unwrap();

    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/db/migrations");
    let mut files: Vec<_> = std::fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "sql"))
        .collect();
    files.sort();
    for file in files {
        let sql = std::fs::read_to_string(&file).unwrap();
        for statement in sql.split("--> statement-breakpoint") {
            sqlx::raw_sql(statement)
                .execute(&mut db)
                .await
                .unwrap_or_else(|error| panic!("{}: {error}", file.display()));
        }
    }
    sqlx::raw_sql(seed).execute(&mut db).await.unwrap();
    let base = std::env::var("PRDM_TEST_APP_URL").unwrap();
    let (server, _) = base.rsplit_once('/').unwrap();
    let pool = PgPool::connect_with(app.database(&name)).await.unwrap();
    (pool, format!("{server}/{name}"))
}
