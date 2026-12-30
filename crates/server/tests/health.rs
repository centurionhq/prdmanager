#[tokio::test]
async fn health_answers_ok() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, prdm_server::app()).await });

    let response = reqwest::get(format!("http://{address}{}", prdm_server::HEALTH_PATH))
        .await
        .unwrap();

    assert_eq!(response.status(), 200);
    assert_eq!(response.text().await.unwrap(), r#"{"status":"ok"}"#);
}
