mod support;

use std::{convert::Infallible, fmt::Write as _, net::SocketAddr, time::Duration};

use axum::{body::Body, extract::Request, http::header, response::IntoResponse, Router};
use hyper_util::rt::TokioIo;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

/// A stand-in for the Node server: it echoes what it received, streams forever on `/events` and
/// accepts upgrades, echoing the bytes.
async fn upstream(mut request: Request) -> axum::response::Response {
    if request.headers().contains_key(header::UPGRADE) {
        let upgrade = hyper::upgrade::on(&mut request);
        tokio::spawn(async move {
            let (mut reader, mut writer) = tokio::io::split(TokioIo::new(upgrade.await.unwrap()));
            tokio::io::copy(&mut reader, &mut writer).await
        });
        return (
            axum::http::StatusCode::SWITCHING_PROTOCOLS,
            [
                (header::CONNECTION, "upgrade"),
                (header::UPGRADE, "websocket"),
            ],
        )
            .into_response();
    }
    if request.uri().path() == "/events" {
        let first = futures_util::stream::once(async { Ok::<_, Infallible>("data: one\n\n") });
        let never = futures_util::stream::pending();
        let body = Body::from_stream(futures_util::StreamExt::chain(first, never));
        return ([(header::CONTENT_TYPE, "text/event-stream")], body).into_response();
    }
    let mut seen = format!("{} {}\n", request.method(), request.uri());
    for (name, value) in request.headers() {
        writeln!(seen, "{name}: {}", value.to_str().unwrap()).unwrap();
    }
    let body = axum::body::to_bytes(request.into_body(), 1024)
        .await
        .unwrap();
    seen.push_str(std::str::from_utf8(&body).unwrap());
    let cookies = [(header::SET_COOKIE, "a=1"), (header::SET_COOKIE, "b=2")];
    (axum::response::AppendHeaders(cookies), seen).into_response()
}

async fn start(trust_proxy: bool) -> SocketAddr {
    let upstream = support::serve(Router::new().fallback(upstream)).await;
    support::gateway(upstream, trust_proxy).await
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

#[tokio::test]
async fn forwards_the_request_and_the_response_without_trusting_the_client() {
    let gateway = start(false).await;

    let response = reqwest::Client::new()
        .post(format!("http://{gateway}/api/x?q=1"))
        .header("host", "centurion.example")
        .header("origin", "https://centurion.example")
        .header("cookie", "session=abc")
        .header("x-forwarded-for", "6.6.6.6")
        .header("x-forwarded-host", "evil.example")
        .header("x-real-ip", "6.6.6.6")
        .header("forwarded", "for=6.6.6.6")
        .body("payload")
        .send()
        .await
        .unwrap();

    assert_eq!(response.headers().get_all("set-cookie").iter().count(), 2);
    let seen = response.text().await.unwrap();
    for expected in [
        "POST /api/x?q=1\n",
        "host: centurion.example\n",
        "origin: https://centurion.example\n",
        "cookie: session=abc\n",
        "content-length: 7\n",
        "x-forwarded-for: 127.0.0.1\n",
        "x-forwarded-proto: http\n",
        "payload",
    ] {
        assert!(seen.contains(expected), "missing {expected:?} in:\n{seen}");
    }
    for spoofed in ["6.6.6.6", "evil.example"] {
        assert!(!seen.contains(spoofed), "{spoofed} got through:\n{seen}");
    }
}

#[tokio::test]
async fn an_absolute_request_target_does_not_choose_the_upstream() {
    let gateway = start(false).await;

    let (_, response) = raw(
        gateway,
        "GET http://evil.example/x HTTP/1.1\r\nHost: evil.example\r\n\r\n",
    )
    .await;

    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert!(response.contains("GET /x\n"), "{response}");
}

#[tokio::test]
async fn server_sent_events_arrive_before_the_response_ends() {
    let gateway = start(false).await;

    let mut response = reqwest::get(format!("http://{gateway}/events"))
        .await
        .unwrap();
    let first = timeout(Duration::from_secs(5), response.chunk())
        .await
        .unwrap()
        .unwrap();

    assert_eq!(first.unwrap(), "data: one\n\n");
}

#[tokio::test]
async fn a_websocket_upgrade_is_tunnelled_both_ways() {
    let gateway = start(false).await;

    let (mut stream, response) = raw(
        gateway,
        "GET /collab HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    )
    .await;
    assert!(response.starts_with("HTTP/1.1 101"), "{response}");

    stream.write_all(b"ping").await.unwrap();
    let mut echo = [0; 4];
    timeout(Duration::from_secs(5), stream.read_exact(&mut echo))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(&echo, b"ping");
}

#[tokio::test]
async fn an_unreachable_upstream_is_a_bad_gateway() {
    let gateway = support::gateway("127.0.0.1:1".parse().unwrap(), false).await;

    let response = reqwest::get(format!("http://{gateway}/api/x"))
        .await
        .unwrap();

    assert_eq!(response.status(), 502);
}

#[tokio::test]
async fn a_path_node_would_read_as_another_one_is_not_forwarded() {
    let gateway = start(false).await;
    for path in [
        "/api/x/%2e%2e/auth/sign-up/email",
        "/api/x/%2E./auth/sign-up/email",
        "/api/x/../auth/sign-up/email",
        "/api/x\\..\\auth/sign-up/email",
        "/api/%61uth/sign-up/email",
    ] {
        let request = format!("GET {path} HTTP/1.1\r\nhost: h\r\nconnection: close\r\n\r\n");
        let (_, answer) = raw(gateway, &request).await;
        assert!(answer.starts_with("HTTP/1.1 400"), "{path}: {answer}");
    }
    // Escapes that change nothing about the route still go through, as they were written.
    let request =
        "GET /api/x%20y/a%2Fb/.well..known HTTP/1.1\r\nhost: h\r\nconnection: close\r\n\r\n";
    let (_, answer) = raw(gateway, request).await;
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
}
