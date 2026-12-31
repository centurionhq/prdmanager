mod support;

use std::{fmt::Write as _, net::SocketAddr, time::Duration};

use axum::{extract::Request, http::header, response::IntoResponse, Router};
use hyper_util::rt::TokioIo;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

/// A stand-in for `prdm-collab`: it accepts upgrades, echoing the request it saw and then the bytes.
async fn collab(mut request: Request) -> axum::response::Response {
    let mut seen = format!("{} {}\n", request.method(), request.uri());
    for (name, value) in request.headers() {
        writeln!(seen, "{name}: {}", value.to_str().unwrap()).unwrap();
    }
    let upgrade = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        let (mut reader, mut writer) = tokio::io::split(TokioIo::new(upgrade.await.unwrap()));
        writer.write_all(seen.as_bytes()).await?;
        tokio::io::copy(&mut reader, &mut writer).await
    });
    (
        axum::http::StatusCode::SWITCHING_PROTOCOLS,
        [
            (header::CONNECTION, "upgrade"),
            (header::UPGRADE, "websocket"),
        ],
    )
        .into_response()
}

async fn start() -> SocketAddr {
    let collab = support::serve(Router::new().fallback(collab)).await;
    support::gateway(collab, false).await
}

/// Reads until `wanted` has arrived.
async fn read_until(stream: &mut TcpStream, mut seen: String, wanted: &str) -> String {
    let mut buffer = [0; 4096];
    while !seen.contains(wanted) {
        let read = timeout(Duration::from_secs(5), stream.read(&mut buffer))
            .await
            .unwrap()
            .unwrap();
        assert!(read > 0, "closed after: {seen}");
        seen.push_str(&String::from_utf8_lossy(&buffer[..read]));
    }
    seen
}

/// Writes `request` on a new connection and returns it with the first bytes that come back.
async fn raw(address: SocketAddr, request: &str) -> (TcpStream, String) {
    let mut stream = TcpStream::connect(address).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut buffer = [0; 4096];
    let read = timeout(Duration::from_secs(5), stream.read(&mut buffer))
        .await
        .unwrap()
        .unwrap();
    (
        stream,
        String::from_utf8_lossy(&buffer[..read]).into_owned(),
    )
}

const UPGRADE: &str = "Connection: Upgrade\r\nUpgrade: websocket\r\n";

#[tokio::test]
async fn a_websocket_upgrade_of_collab_is_tunnelled_without_trusting_the_client() {
    let gateway = start().await;

    let (mut stream, response) = raw(
        gateway,
        &format!(
            "GET /collab?q=1 HTTP/1.1\r\nHost: centurion.example\r\nOrigin: https://centurion.example\r\n\
             Cookie: session=abc\r\nX-Forwarded-For: 6.6.6.6\r\nX-Real-Ip: 6.6.6.6\r\n{UPGRADE}\r\n"
        ),
    )
    .await;
    assert!(response.starts_with("HTTP/1.1 101"), "{response}");
    stream.write_all(b"ping").await.unwrap();
    let seen = read_until(&mut stream, response, "ping").await;

    for expected in [
        "GET /collab?q=1\n",
        "host: centurion.example\n",
        "origin: https://centurion.example\n",
        "cookie: session=abc\n",
        "x-forwarded-for: 127.0.0.1\n",
    ] {
        assert!(seen.contains(expected), "missing {expected:?} in:\n{seen}");
    }
    assert!(!seen.contains("6.6.6.6"), "{seen}");
}

#[tokio::test]
async fn nothing_but_collab_is_sent_anywhere() {
    let gateway = start().await;
    for target in [
        "/api/x",
        "/collab/x",
        "/x/%2e%2e/collab",
        "http://evil.example/x",
    ] {
        let request =
            format!("GET {target} HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n");
        let (mut stream, response) = raw(gateway, &request).await;
        let answer = read_until(&mut stream, response, "route not found").await;
        assert!(answer.starts_with("HTTP/1.1 404"), "{target}: {answer}");
    }
}

#[tokio::test]
async fn an_unreachable_prdm_collab_is_a_bad_gateway() {
    let gateway = support::gateway("127.0.0.1:1".parse().unwrap(), false).await;

    let response = reqwest::get(format!("http://{gateway}/collab"))
        .await
        .unwrap();

    assert_eq!(response.status(), 502);
}
