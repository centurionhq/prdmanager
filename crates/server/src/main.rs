use prdm_server::config::Config;
use tracing_subscriber::EnvFilter;

#[cfg(target_os = "linux")]
#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut arguments = std::env::args().skip(1);
    if arguments.next().as_deref() == Some("bootstrap-superadmin") {
        let additional = arguments.any(|argument| argument == "--additional");
        let var = |name: &str| std::env::var(name).ok();
        if let Err(error) = prdm_server::bootstrap_superadmin_command(additional, var).await {
            eprintln!("[bootstrap-superadmin] {error}");
            std::process::exit(1);
        }
        return Ok(());
    }
    let config = Config::from_vars(|name| std::env::var(name).ok())?;
    // Reads the environment, says whether it would serve its routes, and stops: nothing is opened.
    if std::env::args().nth(1).as_deref() == Some("check-config") {
        if config.api.is_none() {
            return Err(
                "DATABASE_URL, BETTER_AUTH_SECRET, PRDM_PUBLIC_URL or FALKORDB_PASSWORD is unset"
                    .into(),
            );
        }
        println!("configuration ok");
        return Ok(());
    }
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_new(&config.log_filter)?)
        .init();

    if config.api.is_none() {
        tracing::warn!("DATABASE_URL, BETTER_AUTH_SECRET, PRDM_PUBLIC_URL or FALKORDB_PASSWORD is unset: everything is proxied");
    }
    prdm_server::startup(&config).await;
    let listener = tokio::net::TcpListener::bind(config.listen).await?;
    tracing::info!(address = %listener.local_addr()?, upstream = %config.upstream, "listening");
    // The process runs until it is told to stop: it never exits on its own for being idle.
    prdm_server::serve(
        listener,
        prdm_server::app(&config),
        prdm_server::HEADER_READ_TIMEOUT,
    )
    .await;
    Ok(())
}
