//! Configuration, read once from the environment at start.

use std::net::SocketAddr;

/// Where the gateway listens when `PRDM_GATEWAY_LISTEN` is unset. Loopback, and not the Node port.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:4611";

/// Everything the gateway reads from the environment.
#[derive(Debug, Clone)]
pub struct Config {
    /// `PRDM_GATEWAY_LISTEN`.
    pub listen: SocketAddr,
    /// `PRDM_GATEWAY_LOG`, in `tracing` filter syntax. Defaults to `info`.
    pub log_filter: String,
}

impl Config {
    /// Builds the configuration from `var`, normally `|name| std::env::var(name).ok()`.
    ///
    /// # Errors
    /// Returns a message naming the variable that is set to an invalid value.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let listen = var("PRDM_GATEWAY_LISTEN").unwrap_or_else(|| DEFAULT_LISTEN.into());
        let listen = listen
            .parse()
            .map_err(|_| format!("PRDM_GATEWAY_LISTEN must be ip:port, got {listen:?}"))?;
        let log_filter = var("PRDM_GATEWAY_LOG").unwrap_or_else(|| "info".into());
        Ok(Self { listen, log_filter })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listens_on_loopback_by_default_and_rejects_a_bad_address() {
        let default = Config::from_vars(|_| None).unwrap();
        assert_eq!(default.listen, DEFAULT_LISTEN.parse().unwrap());
        assert!(default.listen.ip().is_loopback());

        let error = Config::from_vars(|_| Some("nope".into())).unwrap_err();
        assert!(error.contains("PRDM_GATEWAY_LISTEN"), "{error}");
    }
}
