mod support;

#[tokio::test]
async fn health_is_answered_by_the_gateway_even_without_the_upstream() {
    let gateway = support::gateway("127.0.0.1:1".parse().unwrap(), false).await;

    let response = reqwest::get(format!("http://{gateway}{}", prdm_server::HEALTH_PATH))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    assert_eq!(response.text().await.unwrap(), r#"{"status":"ok"}"#);
}
