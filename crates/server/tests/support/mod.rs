use std::net::SocketAddr;

use axum::Router;

/// Serves `app` on a free loopback port.
#[allow(dead_code)] // not every test binary starts one
pub async fn serve(app: Router) -> SocketAddr {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let service = app.into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(listener, service).await });
    address
}

/// The server with no database, tunnelling `/collab` to `collab`.
#[allow(dead_code)] // not every test binary starts one
pub async fn gateway(collab: SocketAddr, trust_proxy: bool) -> SocketAddr {
    let collab = format!("http://{collab}");
    let config = prdm_server::config::Config::from_vars(|name| match name {
        "PRDM_GATEWAY_COLLAB_UPSTREAM" => Some(collab.clone()),
        "PRDM_GATEWAY_TRUST_PROXY" => Some(u8::from(trust_proxy).to_string()),
        _ => None,
    })
    .unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let app = prdm_server::app(&config);
    tokio::spawn(prdm_server::serve(
        listener,
        app,
        prdm_server::HEADER_READ_TIMEOUT,
    ));
    address
}
