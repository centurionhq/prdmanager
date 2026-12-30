//! Against a real Postgres with the migrations of `packages/db`. Ignored unless asked for:
//! `PRDM_TEST_OWNER_URL` and `PRDM_TEST_APP_URL` name the `prdm_owner` and `prdm_app` connections of
//! a throwaway server set up by `docker/postgres/init`, then `cargo test --test auth -- --ignored`.

mod support;

use std::{net::SocketAddr, path::Path, str::FromStr, time::SystemTime};

use axum::{routing::get, Router};
use base64::{engine::general_purpose::STANDARD, Engine};
use hmac::{Hmac, Mac};
use prdm_server::{
    auth::{
        session_cookie_name, BearerAuth, OrgAccess, ProjectAccess, Scope, Session, SessionAuth,
        Superadmin, Token,
    },
    permissions::Action,
};
use sha2::Sha256;
use sqlx::{postgres::PgConnectOptions, Connection, PgConnection, PgPool};

const SECRET: &str = "test-secret-test-secret-test-secret-0001";

/// Two organizations with a project of the same slug `p`, and one user per case.
const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt")
  SELECT u, u, u || '@example.test', now(), now()
  FROM unnest(ARRAY['dev', 'boss', 'idle', 'outsider', 'late', 'root', 'bare']) u;
UPDATE "user" SET "twoFactorEnabled" = true WHERE id = 'root';
INSERT INTO platform_admins (user_id) VALUES ('root'), ('bare');
INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
  SELECT id, 'token-' || id, id,
         now() + CASE WHEN id = 'late' THEN interval '-1 minute' ELSE interval '1 day' END,
         now(), now()
  FROM "user";
INSERT INTO organization (id, name, slug, "createdAt")
  VALUES ('o1', 'One', 'one', now()), ('o2', 'Two', 'two', now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES
  ('m1', 'o1', 'dev', 'member', now()), ('m2', 'o1', 'boss', 'owner', now()),
  ('m3', 'o1', 'idle', 'member', now()), ('m4', 'o2', 'outsider', 'owner', now()),
  ('m5', 'o1', 'late', 'owner', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001'),
  ('00000000-0000-0000-0000-000000000002', 'o2', 'p', 'P', 'prj_0000000000000002'),
  ('00000000-0000-0000-0000-000000000003', 'o2', 'only-two', 'Q', 'prj_0000000000000003');
INSERT INTO project_members (project_id, user_id, org_id, role)
  VALUES ('00000000-0000-0000-0000-000000000001', 'dev', 'o1', 'developer');
INSERT INTO api_tokens (org_id, kind, user_id, name, prefix, secret_hash, scopes, expires_at, revoked_at, created_by)
  SELECT 'o1', 'personal', 'dev', t, t, encode(sha256(convert_to(rpad(t, 32, '-'), 'UTF8')), 'hex'),
         ARRAY['mcp:read'],
         now() + CASE WHEN t = 'expired' THEN interval '-1 minute' ELSE interval '1 day' END,
         CASE WHEN t = 'revoked' THEN now() END, 'dev'
  FROM unnest(ARRAY['live', 'expired', 'revoked']) t;
"#;

/// A new database with the schema and the seed; returns a pool on it as `prdm_app`.
async fn database() -> PgPool {
    let url = |name: &str| {
        let value = std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
        PgConnectOptions::from_str(&value).unwrap()
    };
    let (owner, app) = (url("PRDM_TEST_OWNER_URL"), url("PRDM_TEST_APP_URL"));
    let nanos = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_nanos();
    let name = format!("rustauth_{nanos}");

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
    sqlx::raw_sql(SEED).execute(&mut db).await.unwrap();
    PgPool::connect_with(app.database(&name)).await.unwrap()
}

async fn show(access: ProjectAccess) -> String {
    let publish = access.require(Action::Publish).is_ok();
    format!(
        "{} {} {:?} {publish}",
        access.user_id, access.org_id, access.role
    )
}

async fn me(session: Session) -> String {
    session.email
}

async fn org(access: OrgAccess) -> String {
    format!("{} {:?}", access.org_id, access.role)
}

async fn admin(Superadmin(session): Superadmin) -> String {
    session.user_id
}

fn cookie(token: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(SECRET.as_bytes()).unwrap();
    mac.update(token.as_bytes());
    let signature = STANDARD.encode(mac.finalize().into_bytes());
    let name = session_cookie_name(None, "http://localhost");
    format!("{name}={token}.{signature}")
}

async fn call(server: SocketAddr, method: &str, path: &str, user: &str) -> (u16, String) {
    let response = reqwest::Client::new()
        .request(method.parse().unwrap(), format!("http://{server}/{path}"))
        .header("cookie", cookie(&format!("token-{user}")))
        .send()
        .await
        .unwrap();
    let status = response.status().as_u16();
    (status, response.text().await.unwrap())
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn a_session_opens_only_the_projects_its_user_can_see() {
    let pool = database().await;
    let name = session_cookie_name(None, "http://localhost");
    let server = support::serve(
        Router::new()
            .route("/{org_slug}/{project_slug}", get(show).post(show))
            .route("/me", get(me))
            .route("/org/{org_slug}", get(org))
            .route("/admin", get(admin))
            .with_state(SessionAuth::new(pool, SECRET, name)),
    )
    .await;

    for (path, user, expected) in [
        ("one/p", "dev", "dev o1 Developer false"),
        ("one/p", "boss", "boss o1 Admin true"),
        ("me", "idle", "idle@example.test"),
        ("org/one", "idle", "o1 Member"),
        ("admin", "root", "root"),
    ] {
        let answer = call(server, "GET", path, user).await;
        assert_eq!(answer, (200, expected.to_owned()));
    }
    for (method, path, user, status) in [
        ("GET", "one/p", "nobody", 401),
        ("GET", "one/p", "late", 401),
        ("GET", "one/p", "idle", 404),
        ("GET", "one/p", "outsider", 404),
        ("GET", "two/p", "boss", 404),
        ("GET", "one/only-two", "boss", 404),
        ("POST", "one/p", "boss", 403),
        ("GET", "me", "late", 401),
        ("GET", "org/one", "outsider", 404),
        ("GET", "admin", "boss", 403),
        ("GET", "admin", "bare", 403),
    ] {
        let answer = call(server, method, path, user).await;
        assert_eq!(answer.0, status, "{method} {path} as {user}: {}", answer.1);
    }
}

async fn scopes(token: Token) -> String {
    let write = token.require(Scope::McpWrite).unwrap_err();
    let baseline = token.require(Scope::ReportsBaseline).unwrap_err();
    assert!(token.require(Scope::McpRead).is_ok());
    let user = token.user_id.unwrap_or_default();
    format!("{user}: {}; {}", write.message(), baseline.message())
}

#[tokio::test]
#[ignore = "needs a throwaway Postgres, see the top of this file"]
async fn only_a_live_token_of_the_database_gets_in() {
    let pool = database().await;
    let auth = BearerAuth::new(pool.clone(), false, &[]);
    let server = support::serve(Router::new().route("/", get(scopes)).with_state(auth)).await;
    for (name, status) in [
        ("live", 200),
        ("expired", 401),
        ("revoked", 401),
        ("unknown", 401),
    ] {
        // The checksum of sixteen zeros is 68; the secret is the name, padded as in the seed.
        let token = format!("prdm_pat_000000000000000068.{name:-<32}");
        let response = reqwest::Client::new()
            .get(format!("http://{server}/"))
            .bearer_auth(token)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status().as_u16(), status, "{name}");
        if status == 200 {
            assert_eq!(
                response.text().await.unwrap(),
                "dev: token does not carry the mcp:write scope; \
                 scope reports:baseline is not allowed for personal tokens"
            );
        }
    }
    // Row level security hides the table outside its organization.
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let used: Vec<String> = sqlx::query_scalar(
        "SELECT name FROM api_tokens WHERE last_used_at IS NOT NULL ORDER BY name",
    )
    .fetch_all(&mut *tx)
    .await
    .unwrap();
    assert_eq!(used, ["live"]);
}
