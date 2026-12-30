//! What every route served here has in common. No database is reached: the refusal comes first.

mod support;

use axum::{routing::any, Router};

#[tokio::test]
async fn a_served_route_answers_like_node_and_its_other_methods_are_proxied() {
    let upstream = support::serve(Router::new().fallback(any(|| async { "node" }))).await;
    let upstream = format!("http://{upstream}");
    let config = prdm_server::config::Config::from_vars(|name| {
        Some(match name {
            "PRDM_GATEWAY_UPSTREAM" => upstream.clone(),
            "DATABASE_URL" => "postgres://unused@127.0.0.1:1/unused".into(),
            "BETTER_AUTH_SECRET" => "test-secret-test-secret-test-secret-0001".into(),
            "PRDM_PUBLIC_URL" => "http://localhost:4601".into(),
            "FALKORDB_PASSWORD" => "unused".into(),
            _ => return None,
        })
    })
    .unwrap();
    let gateway = support::serve(prdm_server::app(&config)).await;
    let url = format!("http://{gateway}/api/app/organizations/o/projects/p/graph/full");

    let refused = reqwest::get(&url).await.unwrap();
    assert_eq!(refused.status(), 401);
    let headers = refused.headers().clone();
    assert_eq!(headers["content-type"], "application/json; charset=utf-8");
    assert_eq!(headers["x-content-type-options"], "nosniff");
    assert_eq!(headers["referrer-policy"], "no-referrer");
    let csp = headers["content-security-policy"].to_str().unwrap();
    assert!(csp.starts_with("default-src 'self'; script-src 'self'; style-src 'self' 'nonce-"));
    assert!(csp.contains("connect-src 'self' ws://localhost:4601; font-src"));
    assert_eq!(
        refused.text().await.unwrap(),
        r#"{"error":{"code":"unauthorized","message":"unauthorized"}}"#
    );

    // Node computes the overview: it must not be read as the slug of a project.
    let overview = format!("http://{gateway}/api/app/organizations/o/projects/overview");
    let overview = reqwest::get(&overview).await.unwrap();
    assert!(!overview.headers().contains_key("content-security-policy"));
    assert_eq!(overview.text().await.unwrap(), "node");

    let proxied = reqwest::Client::new().post(&url).send().await.unwrap();
    assert!(!proxied.headers().contains_key("content-security-policy"));
    assert_eq!(proxied.text().await.unwrap(), "node");
}
