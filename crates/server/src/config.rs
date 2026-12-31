//! Configuration, read once from the environment at start.

use std::net::{IpAddr, SocketAddr};

use reqwest::Url;

use crate::{public_site, state};

/// Where the server listens when `PRDM_GATEWAY_LISTEN` is unset.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:4601";

/// What `prdm-server` runs with: everything it serves switched on, from the variables of an install. What
/// `var` sets wins. The library alone leaves each switch off.
pub fn with_defaults<'a>(
    var: impl Fn(&str) -> Option<String> + 'a,
) -> impl Fn(&str) -> Option<String> + 'a {
    move |name| {
        if let Some(value) = var(name) {
            return Some(value);
        }
        let set = |name: &str| var(name).filter(|value| !value.is_empty());
        let loopback = |port: &str| Some(format!("127.0.0.1:{port}"));
        match name {
            "PRDM_GATEWAY_AUTH"
            | "PRDM_GATEWAY_DESIGN"
            | "PRDM_GATEWAY_EXPORTS"
            | "PRDM_GATEWAY_LIVEDOC"
            | "PRDM_GATEWAY_ROUTES"
            | "PRDM_GATEWAY_STATIC" => Some("1".into()),
            "PRDM_GATEWAY_AGENT" => set("DEEPSEEK_API_KEY").map(|_| "1".into()),
            "PRDM_RUST_JOB_LANES" => Some("design,export,video".into()),
            "PRDM_GATEWAY_LISTEN" => set("PRDM_SERVER_PORT").and_then(|port| loopback(&port)),
            "PRDM_GATEWAY_TRUST_PROXY" => set("PRDM_TRUST_PROXY"),
            "PRDM_GATEWAY_COLLAB_UPSTREAM" => Some("http://127.0.0.1:4612".into()),
            "PRDM_GATEWAY_COLLAB_INTERNAL_URL" => {
                set("PRDM_COLLAB_INTERNAL_URL").or_else(|| Some("http://127.0.0.1:4613".into()))
            }
            "PRDM_GATEWAY_PREVIEW_LISTEN" => set("PRDM_PREVIEW_URL")
                .and_then(|_| loopback(set("PRDM_PREVIEW_PORT").as_deref().unwrap_or("4602"))),
            _ => None,
        }
    }
}

/// Everything the gateway reads from the environment.
#[derive(Debug, Clone)]
pub struct Config {
    /// `PRDM_GATEWAY_LISTEN`.
    pub listen: SocketAddr,
    /// `PRDM_GATEWAY_LOG`, in `tracing` filter syntax. Defaults to `info`.
    pub log_filter: String,
    /// `PRDM_GATEWAY_COLLAB_UPSTREAM`: where `/collab` goes, `prdm-collab` on loopback. It is the only
    /// place a request is ever sent.
    pub collab_upstream: Option<Url>,
    /// `PRDM_GATEWAY_TRUST_PROXY=1`: a front proxy on this machine says who the client is.
    pub trust_proxy: bool,
    /// What the routes need. `None` serves none of them.
    pub api: Option<state::Settings>,
    /// `PRDM_GATEWAY_STATIC=1`: the SPA, `/api/health` and the plugin repository.
    pub site: Option<public_site::Settings>,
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
        let collab_upstream = var("PRDM_GATEWAY_COLLAB_UPSTREAM")
            .filter(|value| !value.is_empty())
            .map(|value| {
                loopback_origin(&value).ok_or_else(|| {
                    format!("PRDM_GATEWAY_COLLAB_UPSTREAM must be http://<loopback ip>:<port>, got {value:?}")
                })
            })
            .transpose()?;
        let trust_proxy = match var("PRDM_GATEWAY_TRUST_PROXY").as_deref() {
            None | Some("0") => false,
            Some("1") => true,
            Some(other) => {
                return Err(format!(
                    "PRDM_GATEWAY_TRUST_PROXY must be 0 or 1, got {other:?}"
                ))
            }
        };
        let api = state::Settings::from_vars(&var)?;
        let site = public_site::Settings::from_vars(&var)?;
        if site.is_some() && api.is_none() {
            return Err("PRDM_GATEWAY_STATIC=1 needs DATABASE_URL, BETTER_AUTH_SECRET, PRDM_PUBLIC_URL and FALKORDB_PASSWORD".into());
        }
        Ok(Self {
            listen,
            log_filter,
            collab_upstream,
            trust_proxy,
            api,
            site,
        })
    }
}

/// An IP literal, so that no name resolution decides where the traffic goes.
pub(crate) fn loopback_origin(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    let host = url.host_str()?.trim_matches(['[', ']']);
    let is_origin = url.scheme() == "http"
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    (is_origin && host.parse::<IpAddr>().ok()?.is_loopback()).then_some(url)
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

    #[test]
    fn the_live_document_routes_are_off_unless_asked_and_need_prdm_collab() {
        let config = |extra: &'static [(&str, &str)]| {
            let base = [
                ("DATABASE_URL", "postgres://u@127.0.0.1/db"),
                ("BETTER_AUTH_SECRET", "0123456789012345678901234567890123"),
                ("PRDM_PUBLIC_URL", "http://localhost:4601"),
                ("FALKORDB_PASSWORD", "p"),
            ];
            Config::from_vars(move |name| {
                let found = base.iter().chain(extra).find(|(key, _)| *key == name);
                found.map(|(_, value)| (*value).to_owned())
            })
        };
        let live = |config: Config| config.api.is_some_and(|api| api.live_routes);
        assert!(!live(config(&[]).unwrap()));
        let on: &[(&str, &str)] = &[
            ("PRDM_GATEWAY_LIVEDOC", "1"),
            ("PRDM_GATEWAY_COLLAB_INTERNAL_URL", "http://127.0.0.1:4613"),
            ("PRDM_COLLAB_INTERNAL_SECRET", "s"),
        ];
        assert!(live(config(on).unwrap()));
        for bad in [
            &[("PRDM_GATEWAY_LIVEDOC", "1")],
            &[("PRDM_GATEWAY_LIVEDOC", "yes")],
        ] {
            let error = config(bad).unwrap_err();
            assert!(error.contains("PRDM_GATEWAY_LIVEDOC"), "{error}");
        }
    }

    #[test]
    fn the_collab_upstream_can_only_be_on_loopback() {
        let upstream = |value: &str| {
            let value = value.to_owned();
            Config::from_vars(move |name| {
                (name == "PRDM_GATEWAY_COLLAB_UPSTREAM").then(|| value.clone())
            })
        };
        assert!(upstream("http://[::1]:4612").is_ok());
        for bad in [
            "http://10.0.0.1:4601",
            "http://localhost:4601",
            "https://127.0.0.1",
            "http://127.0.0.1/api",
            "http://user@127.0.0.1",
        ] {
            assert!(upstream(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_server_runs_with_everything_on_and_what_is_set_wins() {
        let var = with_defaults(|name| match name {
            "PRDM_GATEWAY_EXPORTS" => Some("0".into()),
            "PRDM_PREVIEW_URL" => Some("http://preview.example.test".into()),
            "PRDM_SERVER_PORT" => Some("4700".into()),
            _ => None,
        });
        assert_eq!(var("PRDM_GATEWAY_ROUTES").as_deref(), Some("1"));
        assert_eq!(var("PRDM_GATEWAY_EXPORTS").as_deref(), Some("0"));
        assert_eq!(
            var("PRDM_GATEWAY_LISTEN").as_deref(),
            Some("127.0.0.1:4700")
        );
        assert_eq!(
            var("PRDM_GATEWAY_PREVIEW_LISTEN").as_deref(),
            Some("127.0.0.1:4602")
        );
        // Without a key there is no agent to switch on.
        assert_eq!(var("PRDM_GATEWAY_AGENT"), None);
    }
}
