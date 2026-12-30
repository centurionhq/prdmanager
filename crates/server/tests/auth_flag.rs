//! `/api/auth/*` is served here only with `PRDM_GATEWAY_AUTH=1`; by default it is forwarded to Node.

mod support;

use std::net::SocketAddr;

use prdm_server::config::Config;

async fn sign_out(flag: Option<&str>) -> u16 {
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
        .post(format!("http://{address}/api/auth/sign-out"))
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
    assert_eq!(sign_out(None).await, 502);
    assert_eq!(sign_out(Some("0")).await, 502);
    // Signed out here, with no database needed for a request without a cookie.
    assert_eq!(sign_out(Some("1")).await, 200);
}
