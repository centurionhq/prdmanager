//! The controlled way out to the network, against a fake one.

use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use bytes::Bytes;
use futures_util::{future::BoxFuture, stream, FutureExt, StreamExt};
use prdm_server::egress::{
    is_public_address, Egress, EgressErrorCode as Code, EgressOptions, GetOptions, Network,
    Request, Response,
};

/// Status, headers and body of a page.
type Page = (u16, Vec<(&'static str, &'static str)>, &'static str);

/// Answers by url with `(status, headers, body)` and keeps what was asked.
#[derive(Default)]
struct Fake {
    names: HashMap<&'static str, Vec<&'static str>>,
    pages: HashMap<&'static str, Page>,
    asked: Mutex<Vec<Request>>,
}

impl Network for Fake {
    fn resolve<'a>(&'a self, host: &'a str) -> BoxFuture<'a, std::io::Result<Vec<IpAddr>>> {
        let found = self.names.get(host).cloned().unwrap_or_default();
        async move { Ok(found.iter().map(|ip| ip.parse().unwrap()).collect()) }.boxed()
    }

    fn send(&self, request: Request) -> BoxFuture<'_, Result<Response, ()>> {
        let page = self.pages.get(request.url.as_str()).cloned();
        self.asked.lock().unwrap().push(request);
        async move {
            let (status, headers, body) = page.ok_or(())?;
            let headers = headers
                .iter()
                .map(|(name, value)| (name.parse().unwrap(), value.parse().unwrap()))
                .collect();
            let body = stream::iter([Ok(Bytes::from_static(body.as_bytes()))]).boxed();
            Ok(Response {
                status,
                headers,
                body,
            })
        }
        .boxed()
    }
}

fn fake() -> Fake {
    let mut fake = Fake::default();
    fake.names.insert("a.test", vec!["93.184.216.34"]);
    fake.names.insert("b.test", vec!["93.184.216.35"]);
    fake.names
        .insert("in.test", vec!["93.184.216.34", "10.0.0.1"]);
    fake.pages.insert(
        "https://a.test/",
        (200, vec![("content-type", "text/plain")], "hello"),
    );
    fake.pages.insert(
        "https://a.test/go",
        (302, vec![("location", "https://b.test/x")], ""),
    );
    fake.pages.insert(
        "https://a.test/out",
        (302, vec![("location", "https://c.test/")], ""),
    );
    fake.pages.insert(
        "https://a.test/in",
        (302, vec![("location", "https://in.test/")], ""),
    );
    fake.pages.insert(
        "https://a.test/loop",
        (302, vec![("location", "/loop")], ""),
    );
    fake.pages.insert(
        "https://a.test/gz",
        (200, vec![("content-encoding", "gzip")], "x"),
    );
    fake.pages
        .insert("https://b.test/x", (200, vec![], "moved"));
    fake
}

fn egress(network: Arc<Fake>, hosts: &[&str]) -> Egress {
    Egress::new(EgressOptions {
        allowed_hosts: hosts.iter().map(ToString::to_string).collect(),
        max_bytes: 8,
        network,
        ..EgressOptions::default()
    })
}

async fn code(egress: &Egress, url: &str) -> Code {
    egress
        .get(url, GetOptions::default())
        .await
        .unwrap_err()
        .code
}

#[tokio::test]
async fn only_allowed_https_hosts_with_public_addresses() {
    let network = Arc::new(fake());
    assert_eq!(
        code(&egress(network.clone(), &[]), "https://a.test/").await,
        Code::NetworkDisabled
    );
    let egress = egress(network.clone(), &["A.test", "in.test", "b.test"]);
    for (url, expected) in [
        ("nope", Code::InvalidUrl),
        ("http://a.test/", Code::NotHttps),
        ("https://u:p@a.test/", Code::InvalidUrl),
        ("https://a.test:8443/", Code::InvalidUrl),
        ("https://c.test/", Code::HostNotAllowed),
        ("https://in.test/", Code::AddressNotAllowed),
    ] {
        assert_eq!(code(&egress, url).await, expected, "{url}");
    }
    assert!(network.asked.lock().unwrap().is_empty());
    let found = egress
        .get("https://a.test/", GetOptions::default())
        .await
        .unwrap();
    assert_eq!(
        (found.body.as_slice(), found.content_type.as_str()),
        (&b"hello"[..], "text/plain")
    );
    let asked = network.asked.lock().unwrap();
    assert_eq!(asked[0].address, "93.184.216.34".parse::<IpAddr>().unwrap());
}

#[tokio::test]
async fn redirects_are_checked_and_secrets_stay_with_the_first_host() {
    let network = Arc::new(fake());
    let egress = egress(network.clone(), &["a.test", "b.test", "in.test"]);
    let options = GetOptions {
        secret_headers: vec![("authorization".into(), "token".into())],
        ..GetOptions::default()
    };
    let found = egress.get("https://a.test/go", options).await.unwrap();
    assert_eq!(found.url, "https://b.test/x");
    let secrets: Vec<bool> = network
        .asked
        .lock()
        .unwrap()
        .iter()
        .map(|request| {
            request
                .headers
                .iter()
                .any(|(name, _)| name == "authorization")
        })
        .collect();
    assert_eq!(secrets, [true, false]);
    assert_eq!(
        code(&egress, "https://a.test/out").await,
        Code::HostNotAllowed
    );
    assert_eq!(
        code(&egress, "https://a.test/in").await,
        Code::AddressNotAllowed
    );
    assert_eq!(
        code(&egress, "https://a.test/loop").await,
        Code::TooManyRedirects
    );
}

/// A network that never answers.
struct Mute;
impl Network for Mute {
    fn resolve<'a>(&'a self, _: &'a str) -> BoxFuture<'a, std::io::Result<Vec<IpAddr>>> {
        futures_util::future::pending().boxed()
    }
    fn send(&self, _: Request) -> BoxFuture<'_, Result<Response, ()>> {
        futures_util::future::pending().boxed()
    }
}

#[tokio::test]
async fn statuses_encodings_sizes_and_the_deadline() {
    let mut network = fake();
    network
        .pages
        .insert("https://a.test/big", (200, vec![], "123456789"));
    network
        .pages
        .insert("https://a.test/404", (404, vec![], ""));
    let egress = egress(Arc::new(network), &["a.test"]);
    assert_eq!(code(&egress, "https://a.test/big").await, Code::TooLarge);
    assert_eq!(
        code(&egress, "https://a.test/gz").await,
        Code::UnsupportedEncoding
    );
    assert_eq!(code(&egress, "https://a.test/none").await, Code::Failed);
    let error = egress
        .get("https://a.test/404", GetOptions::default())
        .await
        .unwrap_err();
    assert_eq!((error.code, error.status), (Code::BadStatus, Some(404)));

    let slow = Egress::new(EgressOptions {
        allowed_hosts: vec!["a.test".into()],
        timeout: Duration::from_millis(20),
        network: Arc::new(Mute),
        ..EgressOptions::default()
    });
    assert_eq!(code(&slow, "https://a.test/").await, Code::Timeout);
}

#[test]
fn inward_addresses_are_not_public_even_with_the_wildcard() {
    for address in [
        "127.0.0.1",
        "10.1.2.3",
        "100.100.1.1",
        "169.254.169.254",
        "172.31.0.1",
        "192.168.1.1",
        "0.0.0.0",
        "224.0.0.1",
        "255.255.255.255",
        "::1",
        "::",
        "fe80::1",
        "fc00::1",
        "::ffff:127.0.0.1",
        "2001:db8::1",
        "2002:7f00:1::",
        "2001::1",
        "3fff::1",
    ] {
        assert!(!is_public_address(address.parse().unwrap()), "{address}");
    }
    for address in ["93.184.216.34", "172.32.0.1", "2606:4700::1111"] {
        assert!(is_public_address(address.parse().unwrap()), "{address}");
    }
    let any = Egress::new(EgressOptions {
        allowed_hosts: vec!["*".into()],
        wildcard: true,
        ..EgressOptions::default()
    });
    assert!(any.allows("example.com") && any.allows("93.184.216.34"));
    assert!(!any.allows("127.0.0.1") && !any.allows("[::1]"));
    let named = Egress::new(EgressOptions {
        allowed_hosts: vec!["*".into()],
        ..EgressOptions::default()
    });
    assert!(!named.allows("example.com"));
}
