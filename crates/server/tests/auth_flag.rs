//! `/api/auth/*` and the writes of accounts are served here only with `PRDM_GATEWAY_AUTH=1`; by default it is forwarded to Node.

mod support;

use std::net::SocketAddr;

use prdm_server::config::Config;

async fn post(flag: Option<&str>, path: &str) -> u16 {
    let config = Config::from_vars(|name| {
        Some(
            match name {
                // Nobody listens: a forwarded request is a 502.
                "PRDM_GATEWAY_UPSTREAM" => "http://127.0.0.1:1",
                "PRDM_GATEWAY_AUTH" => return flag.map(str::to_owned),
                "DATABASE_URL" => "postgres://prdm_app:x@127.0.0.1:1/prdm",
                "BETTER_AUTH_SECRET" => "test-secret-test-secret-test-secret-0001",
                "PRDM_PUBLIC_URL" => "http://app.example.test",
                "FALKORDB_PASSWORD" => "x",
                "SMTP_HOST" => "127.0.0.1",
                "SMTP_PORT" => "1",
                "SMTP_FROM" => "prdm <no-reply@example.test>",
                _ => return None,
            }
            .to_owned(),
        )
    })
    .unwrap();
    let address: SocketAddr = support::serve(prdm_server::app(&config)).await;
    let answer = reqwest::Client::new()
        .post(format!("http://{address}{path}"))
        .header("host", "app.example.test")
        .header("content-type", "application/json")
        .body("{}")
        .send()
        .await
        .unwrap();
    answer.status().as_u16()
}

#[tokio::test]
async fn auth_is_forwarded_unless_the_flag_asks_for_it() {
    let sign_out = "/api/auth/sign-out";
    assert_eq!(post(None, sign_out).await, 502);
    assert_eq!(post(Some("0"), sign_out).await, 502);
    // Signed out here, with no database needed for a request without a cookie.
    assert_eq!(post(Some("1"), sign_out).await, 200);
}

#[tokio::test]
async fn the_account_writes_are_forwarded_unless_the_flag_asks_for_them() {
    for path in [
        "/api/app/admin/organizations",
        "/api/app/invitations/x/accept",
    ] {
        assert_eq!(post(None, path).await, 502, "{path}");
        // Refused here by the CSRF check, before anything needs the database.
        assert_eq!(post(Some("1"), path).await, 403, "{path}");
    }
}
