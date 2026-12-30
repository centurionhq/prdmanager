//! The collaborative documents (`/collab`), in a process of their own: a crash or damaged memory in `yrs`
//! reaches neither the gateway nor the sessions (docs/model/collab-go-no-go.md). No edit it acknowledged
//! is lost with it: each one is stored before.

use prdm_server::auth::{session_cookie_name, SessionAuth};
use prdm_server::collab::{
    config::CollabConfig,
    internal,
    permissions::PgPermissions,
    revocations,
    room::DocumentRooms,
    socket::{router, Collab},
};
use sqlx::postgres::PgPoolOptions;
use tokio::signal::unix::{signal, SignalKind};
use tracing_subscriber::EnvFilter;

#[cfg(target_os = "linux")]
#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

#[tokio::main(worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = CollabConfig::from_vars(|name| std::env::var(name).ok())?;
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_new(&config.log_filter)?)
        .init();
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(std::time::Duration::from_secs(5))
        .connect_lazy_with(config.database.clone());
    let cookie = session_cookie_name(config.node_env.as_deref(), &config.public_url);
    let rooms = DocumentRooms::new(pool.clone(), config.documents.clone());
    revocations::spawn(pool.clone(), rooms.clone());
    let app = router(Collab {
        auth: SessionAuth::new(pool.clone(), &config.secret, cookie),
        trusted_origins: config.trusted_origins.clone(),
        permissions: PgPermissions::new(pool),
        rooms: rooms.clone(),
        limits: config.limits.clone(),
    });
    let mut terminate = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let listener = tokio::net::TcpListener::bind(config.listen).await?;
    tracing::info!(address = %listener.local_addr()?, "listening");
    if let Some(config) = &config.internal {
        let listener = tokio::net::TcpListener::bind(config.listen).await?;
        tracing::info!(address = %listener.local_addr()?, "listening for the servers");
        let app = internal::router(rooms.clone(), &config.secret);
        tokio::spawn(prdm_server::serve(
            listener,
            app,
            prdm_server::HEADER_READ_TIMEOUT,
        ));
    }
    tokio::select! {
        () = prdm_server::serve(listener, app, prdm_server::HEADER_READ_TIMEOUT) => {}
        _ = terminate.recv() => {}
        _ = interrupt.recv() => {}
    }
    rooms.shutdown().await;
    tracing::info!("stopped");
    Ok(())
}
