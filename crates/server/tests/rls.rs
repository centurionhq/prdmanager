//! Tenant isolation as the database enforces it on `prdm_app`, the role the servers connect as; see the
//! top of `tests/auth.rs` for how to run it: `cargo test --test rls -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use prdm_server::store;
use sqlx::{postgres::PgPoolOptions, PgPool};
use uuid::Uuid;

const SEED: &str = "
INSERT INTO \"user\" (id, name, email, \"emailVerified\", \"createdAt\", \"updatedAt\")
  VALUES ('u1', 'Ana', 'ana@example.test', true, now(), now()),
         ('u2', 'Bo', 'bo@example.test', true, now(), now());
INSERT INTO organization (id, name, slug, \"createdAt\")
  VALUES ('o1', 'One', 'one', now()), ('o2', 'Two', 'two', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001'),
  ('00000000-0000-0000-0000-000000000002', 'o2', 'p', 'P', 'prj_0000000000000002');
INSERT INTO project_members (project_id, user_id, org_id, role)
  VALUES ('00000000-0000-0000-0000-000000000001', 'u1', 'o1', 'admin');
INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, workflow_state)
  VALUES ('o1', '00000000-0000-0000-0000-000000000001', 'BC-001', 'BC', 'Caso', 'docs/bc.md', 'collab', 'draft');
";
const ONE: Uuid = Uuid::from_u128(1);
const TENANT_TABLES_SEEDED: [&str; 3] = ["projects", "project_members", "documents"];

/// The tables that belong to no organization. A new table is tenant data unless it is added here.
const GLOBAL_TABLES: [&str; 16] = [
    // better-auth
    "account",
    "invitation",
    "member",
    "organization",
    "session",
    "twoFactor",
    "user",
    "verification",
    // one row per user, who can belong to several organizations
    "retired_handles",
    "user_locale",
    "user_profile",
    "user_work_profile",
    // the platform's own
    "collab_owner",
    "llm_global_usage",
    "oidc_used_jtis",
    "platform_admins",
];
/// Also global: written by the servers, read only through `read_platform_audit_log`.
const PLATFORM_LOG: &str = "platform_audit_log";

async fn names(pool: &PgPool, query: &str) -> Vec<String> {
    sqlx::query_scalar(query).fetch_all(pool).await.unwrap()
}

async fn tenant_tables(pool: &PgPool) -> Vec<String> {
    let tables = names(
        pool,
        "SELECT relname::text FROM pg_class
         WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm') ORDER BY 1",
    )
    .await;
    tables
        .into_iter()
        .filter(|name| !GLOBAL_TABLES.contains(&name.as_str()) && name != PLATFORM_LOG)
        .collect()
}

async fn count(conn: &mut sqlx::PgConnection, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT count(*) FROM {table}"))
        .fetch_one(conn)
        .await
        .unwrap()
}

async fn refused(pool: &PgPool, org: &str, statement: &str) -> String {
    let mut tx = store::tenant(pool, org).await.unwrap();
    sqlx::query(statement)
        .execute(&mut *tx)
        .await
        .expect_err(statement)
        .to_string()
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn every_tenant_table_has_the_tenant_policy_and_nothing_wider() {
    let pool = postgres::database("").await;
    let tables = tenant_tables(&pool).await;
    assert!(tables.len() > 30, "{tables:?}");
    for table in tables {
        let (org_id_required, enabled, forced): (bool, bool, bool) = sqlx::query_as(
            "SELECT EXISTS (SELECT 1 FROM pg_attribute a
                      WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND a.attnotnull),
                    c.relrowsecurity, c.relforcerowsecurity
             FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = $1",
        )
        .bind(&table)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(org_id_required, "{table}: org_id NOT NULL");
        assert!(enabled && forced, "{table}: RLS enabled and forced");

        // Permissive policies add up: a second one could only widen what is seen.
        let policies: Vec<(String, String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT cmd, permissive, qual, with_check FROM pg_policies
             WHERE schemaname = 'public' AND tablename = $1",
        )
        .bind(&table)
        .fetch_all(&pool)
        .await
        .unwrap();
        let tenant = "(org_id = NULLIF(current_setting('app.org_id'::text, true), ''::text))";
        let expected = (
            "ALL".to_owned(),
            "PERMISSIVE".to_owned(),
            Some(tenant.to_owned()),
            Some(tenant.to_owned()),
        );
        assert_eq!(policies, [expected], "{table}");

        // Foreign keys ignore RLS: only `org_id` in the key keeps a row inside its organization.
        let loose = names(
            &pool,
            &format!(
                "SELECT a.attname::text FROM pg_attribute a
                 WHERE a.attrelid = 'public.\"{table}\"'::regclass
                   AND a.attname IN ('project_id', 'document_id')
                   AND NOT EXISTS (
                     SELECT 1 FROM pg_constraint k
                     JOIN pg_attribute o ON o.attrelid = k.conrelid AND o.attname = 'org_id'
                     WHERE k.conrelid = a.attrelid AND k.contype = 'f'
                       AND k.conkey @> ARRAY[a.attnum, o.attnum])"
            ),
        )
        .await;
        assert!(loose.is_empty(), "{table}: FK without org_id on {loose:?}");
    }
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn the_server_role_cannot_get_around_the_policies() {
    let pool = postgres::database("").await;
    let (role, superuser, bypass, creates): (String, bool, bool, bool) = sqlx::query_as(
        "SELECT rolname::text, rolsuper, rolbypassrls,
                has_schema_privilege(rolname, 'public', 'CREATE')
         FROM pg_roles WHERE rolname = current_user",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(role, "prdm_app");
    assert!(!superuser && !bypass && !creates);

    let member_of = names(
        &pool,
        "SELECT r.rolname::text FROM pg_roles r
         WHERE r.rolname <> current_user AND pg_has_role(current_user, r.oid, 'MEMBER')",
    )
    .await;
    assert!(member_of.is_empty(), "{member_of:?}");
    let owned = names(
        &pool,
        "SELECT relname::text FROM pg_class
         WHERE relnamespace = 'public'::regnamespace AND relowner = current_user::regrole",
    )
    .await;
    assert!(owned.is_empty(), "{owned:?}");

    // A SECURITY DEFINER function runs as its owner, past every policy.
    let unsafe_functions = names(
        &pool,
        "SELECT p.oid::regprocedure::text FROM pg_proc p
         WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
           AND (p.proowner <> 'prdm_owner'::regrole
             OR NOT coalesce('search_path=pg_catalog, public' = ANY (p.proconfig), false)
             OR has_function_privilege('public', p.oid, 'EXECUTE'))",
    )
    .await;
    assert!(unsafe_functions.is_empty(), "{unsafe_functions:?}");

    for (table, allowed, denied) in [
        ("audit_log", "SELECT, INSERT", "UPDATE, DELETE, TRUNCATE"),
        (PLATFORM_LOG, "INSERT", "SELECT, UPDATE, DELETE, TRUNCATE"),
        (
            "platform_admins",
            "SELECT",
            "INSERT, UPDATE, DELETE, TRUNCATE",
        ),
        ("user_content", "SELECT, INSERT, UPDATE", "DELETE, TRUNCATE"),
    ] {
        for (privileges, expected) in [(allowed, true), (denied, false)] {
            for privilege in privileges.split(", ") {
                let has: bool = sqlx::query_scalar("SELECT has_table_privilege($1, $2)")
                    .bind(table)
                    .bind(privilege)
                    .fetch_one(&pool)
                    .await
                    .unwrap();
                assert_eq!(has, expected, "{privilege} on {table}");
            }
        }
    }

    let error = sqlx::query("SELECT * FROM read_platform_audit_log('nobody')")
        .execute(&pool)
        .await
        .unwrap_err();
    assert!(
        error.to_string().contains("not a platform admin"),
        "{error}"
    );
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn an_organization_reads_and_writes_only_its_own_rows() {
    let pool = postgres::database(SEED).await;

    for table in TENANT_TABLES_SEEDED {
        let mut own = store::tenant(&pool, "o1").await.unwrap();
        assert_eq!(count(&mut own, table).await, 1, "{table}");
        let mut unscoped = pool.acquire().await.unwrap();
        assert_eq!(count(&mut unscoped, table).await, 0, "{table} with no org");

        let mut other = store::tenant(&pool, "o2").await.unwrap();
        let mine = format!("SELECT count(*) FROM {table} WHERE org_id = 'o1'");
        let seen: i64 = sqlx::query_scalar(&mine)
            .fetch_one(&mut *other)
            .await
            .unwrap();
        assert_eq!(seen, 0, "{table} from another org");
        for statement in [
            format!("UPDATE {table} SET org_id = 'o2' WHERE org_id = 'o1'"),
            format!("DELETE FROM {table} WHERE org_id = 'o1'"),
        ] {
            let done = sqlx::query(&statement).execute(&mut *other).await.unwrap();
            assert_eq!(done.rows_affected(), 0, "{statement}");
        }
    }

    let error = refused(
        &pool,
        "o2",
        "INSERT INTO projects (org_id, slug, name, graph_project_id)
         VALUES ('o1', 'x', 'X', 'prj_000000000000000a')",
    )
    .await;
    assert!(error.contains("row-level security"), "{error}");

    // Its own `org_id` passes the policy; the project of another organization does not pass the key.
    let error = refused(
        &pool,
        "o2",
        "INSERT INTO project_members (project_id, user_id, org_id, role)
         VALUES ('00000000-0000-0000-0000-000000000001', 'u2', 'o2', 'viewer')",
    )
    .await;
    assert!(error.contains("foreign key"), "{error}");
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn the_organization_does_not_outlive_its_transaction() {
    let (_, url) = postgres::database_with_url(SEED).await;
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&url)
        .await
        .unwrap();

    for commit in [true, false] {
        let mut tx = store::tenant(&pool, "o1").await.unwrap();
        assert_eq!(count(&mut tx, "projects").await, 1);
        if commit {
            tx.commit().await.unwrap();
        } else {
            drop(tx);
        }
        let mut reused = pool.acquire().await.unwrap();
        assert_eq!(count(&mut reused, "projects").await, 0, "commit: {commit}");
    }
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn the_resolvers_give_only_where_something_belongs() {
    let pool = postgres::database(SEED).await;
    let document: Uuid = {
        let mut tx = store::tenant(&pool, "o1").await.unwrap();
        sqlx::query_scalar("SELECT id FROM documents")
            .fetch_one(&mut *tx)
            .await
            .unwrap()
    };

    // With no organization set, and nothing but these columns.
    for (call, expected) in [
        (
            format!("resolve_project('{ONE}')"),
            serde_json::json!({ "org_id": "o1" }),
        ),
        (
            "resolve_graph_project('prj_0000000000000001')".to_owned(),
            serde_json::json!({ "org_id": "o1", "project_id": ONE }),
        ),
        (
            format!("resolve_document('{document}')"),
            serde_json::json!({ "org_id": "o1", "project_id": ONE }),
        ),
    ] {
        let row: serde_json::Value =
            sqlx::query_scalar(&format!("SELECT to_jsonb(r) FROM (SELECT * FROM {call}) r"))
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(row, expected, "{call}");
    }
}
