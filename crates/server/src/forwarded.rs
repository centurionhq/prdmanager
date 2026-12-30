//! The headers that tell the Node server who the client is. It believes them when
//! `PRDM_TRUST_PROXY=1`, so none of what the client sends may reach it.

use std::net::IpAddr;

use axum::http::{HeaderMap, HeaderName, HeaderValue};

/// Other headers some software reads as the client's identity.
const OTHER_IDENTITY: [&str; 5] = [
    "forwarded",
    "x-real-ip",
    "x-client-ip",
    "true-client-ip",
    "cf-connecting-ip",
];

fn last<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let value = headers.get_all(name).iter().next_back()?.to_str().ok()?;
    value.rsplit(',').next().map(str::trim)
}

/// The address of the client: the peer, or what the front proxy on this machine says.
pub fn client_ip(headers: &HeaderMap, peer: IpAddr, trust_proxy: bool) -> IpAddr {
    last(headers, "x-forwarded-for")
        .filter(|_| trust_proxy && peer.is_loopback())
        .and_then(|value| value.parse().ok())
        .unwrap_or(peer)
}

/// Replaces every client-identity header. With `trust_proxy`, a peer on this machine is the front
/// proxy: the last `X-Forwarded-For` entry is the one it added, and the only one that is kept.
pub fn set_client_headers(headers: &mut HeaderMap, peer: IpAddr, trust_proxy: bool) {
    let trusted = trust_proxy && peer.is_loopback();
    let client = client_ip(headers, peer, trust_proxy);
    let proto = match last(headers, "x-forwarded-proto") {
        Some("https") if trusted => "https",
        _ => "http",
    };

    let claimed: Vec<HeaderName> = headers
        .keys()
        .filter(|name| {
            name.as_str().starts_with("x-forwarded-") || OTHER_IDENTITY.contains(&name.as_str())
        })
        .cloned()
        .collect();
    for name in claimed {
        headers.remove(name);
    }
    let client =
        HeaderValue::from_str(&client.to_string()).expect("an IP address is a valid value");
    headers.insert("x-forwarded-for", client);
    headers.insert("x-forwarded-proto", HeaderValue::from_static(proto));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(peer: &str, trust_proxy: bool) -> (String, String) {
        let mut headers = HeaderMap::new();
        headers.append("x-forwarded-for", HeaderValue::from_static("6.6.6.6"));
        headers.append(
            "x-forwarded-for",
            HeaderValue::from_static("7.7.7.7, 8.8.8.8"),
        );
        headers.insert("x-forwarded-proto", HeaderValue::from_static("https"));
        set_client_headers(&mut headers, peer.parse().unwrap(), trust_proxy);
        assert_eq!(headers.get_all("x-forwarded-for").iter().count(), 1);
        let text = |name: &str| headers[name].to_str().unwrap().to_owned();
        (text("x-forwarded-for"), text("x-forwarded-proto"))
    }

    #[test]
    fn only_the_front_proxy_on_this_machine_is_believed() {
        assert_eq!(run("127.0.0.1", true), ("8.8.8.8".into(), "https".into()));
        assert_eq!(run("127.0.0.1", false), ("127.0.0.1".into(), "http".into()));
        assert_eq!(run("10.0.0.9", true), ("10.0.0.9".into(), "http".into()));
    }
}
