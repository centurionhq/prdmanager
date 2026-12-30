//! The server's only way out to the network for what a person asks to import, as
//! `packages/server/src/net/egress.ts` (SDD-155, R18.5). Off unless hosts are allowed. Only https on
//! 443; the name is resolved here, every address it gives must be public, and the connection is made
//! to the address that was checked. Every redirect goes through the same checks. One deadline and one
//! size cap; every request is recorded.
//!
//! ```no_run
//! # async fn example() -> Result<(), prdm_server::egress::EgressError> {
//! use prdm_server::egress::{Egress, EgressOptions, GetOptions};
//! let egress = Egress::new(EgressOptions {
//!     allowed_hosts: vec!["api.github.com".into()],
//!     ..EgressOptions::default()
//! });
//! let found = egress.get("https://api.github.com/zen", GetOptions::default()).await?;
//! # Ok(()) }
//! ```

mod address;
mod https;

use std::{collections::HashSet, io, net::IpAddr, sync::Arc, time::Duration};

use axum::http::{header, HeaderMap};
use bytes::Bytes;
use futures_util::{future::BoxFuture, stream::BoxStream, StreamExt};
use reqwest::Url;

pub use address::is_public_address;
pub use https::Https;

/// Why a request did not give an answer: the codes of Node.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EgressErrorCode {
    NetworkDisabled,
    InvalidUrl,
    NotHttps,
    HostNotAllowed,
    AddressNotAllowed,
    TooManyRedirects,
    BadStatus,
    UnsupportedEncoding,
    TooLarge,
    Timeout,
    Failed,
}

impl EgressErrorCode {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NetworkDisabled => "network_disabled",
            Self::InvalidUrl => "invalid_url",
            Self::NotHttps => "not_https",
            Self::HostNotAllowed => "host_not_allowed",
            Self::AddressNotAllowed => "address_not_allowed",
            Self::TooManyRedirects => "too_many_redirects",
            Self::BadStatus => "bad_status",
            Self::UnsupportedEncoding => "unsupported_encoding",
            Self::TooLarge => "too_large",
            Self::Timeout => "timeout",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EgressError {
    pub code: EgressErrorCode,
    /// Of a [`EgressErrorCode::BadStatus`].
    pub status: Option<u16>,
}

impl From<EgressErrorCode> for EgressError {
    fn from(code: EgressErrorCode) -> Self {
        Self { code, status: None }
    }
}

impl std::fmt::Display for EgressError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "network: {}", self.code.as_str())
    }
}

impl std::error::Error for EgressError {}

/// One hop. The url's host is only for the TLS name and the `Host` header.
#[derive(Debug, Clone)]
pub struct Request {
    pub url: Url,
    /// The address to connect to.
    pub address: IpAddr,
    pub headers: Vec<(String, String)>,
}

pub struct Response {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: BoxStream<'static, Result<Bytes, ()>>,
}

/// What [`Egress`] needs of the network; [`Https`] outside the tests.
pub trait Network: Send + Sync {
    fn resolve<'a>(&'a self, host: &'a str) -> BoxFuture<'a, io::Result<Vec<IpAddr>>>;
    /// Sends a GET and follows nothing.
    fn send(&self, request: Request) -> BoxFuture<'_, Result<Response, ()>>;
}

/// One request, as it is recorded.
#[derive(Debug, Clone)]
pub struct LogEntry {
    pub host: String,
    pub path: String,
    /// `ok` or the code of the failure.
    pub outcome: &'static str,
    pub status: Option<u16>,
    pub bytes: Option<usize>,
}

#[derive(Clone)]
pub struct EgressOptions {
    /// Exact host names. Empty, the default, means nothing goes out.
    pub allowed_hosts: Vec<String>,
    /// Whether `*` among the hosts stands for any public one; every other check stays. Off, the
    /// default: only imports turn it on, never a way out that carries a saved credential.
    pub wildcard: bool,
    pub max_bytes: usize,
    pub timeout: Duration,
    pub max_redirects: u32,
    pub log: Arc<dyn Fn(&LogEntry) + Send + Sync>,
    pub network: Arc<dyn Network>,
}

impl Default for EgressOptions {
    fn default() -> Self {
        Self {
            allowed_hosts: Vec::new(),
            wildcard: false,
            max_bytes: 2 * 1024 * 1024,
            timeout: Duration::from_secs(15),
            max_redirects: 3,
            log: Arc::new(|entry| {
                tracing::info!(host = %entry.host, path = %entry.path, outcome = entry.outcome, status = entry.status, bytes = entry.bytes, "outbound request");
            }),
            network: Arc::new(Https),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct GetOptions {
    pub headers: Vec<(String, String)>,
    /// A credential: sent to the first host only, never to one a redirect names.
    pub secret_headers: Vec<(String, String)>,
    pub max_bytes: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct Fetched {
    /// After redirects: what relative references are resolved against.
    pub url: String,
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
}

/// A url's host without the brackets an IPv6 literal comes in.
fn unbracketed(host: &str) -> &str {
    host.strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host)
}

pub struct Egress {
    options: EgressOptions,
    hosts: HashSet<String>,
    any_host: bool,
}

impl Egress {
    #[must_use]
    pub fn new(options: EgressOptions) -> Self {
        let hosts: HashSet<String> = options
            .allowed_hosts
            .iter()
            .map(|host| host.to_lowercase())
            .collect();
        let any_host = options.wildcard && hosts.contains("*");
        Self {
            options,
            hosts,
            any_host,
        }
    }

    #[must_use]
    pub fn enabled(&self) -> bool {
        !self.hosts.is_empty()
    }

    /// An inward address is not offered by the wildcard: it would only be refused when asked for.
    #[must_use]
    pub fn allows(&self, host: &str) -> bool {
        let name = host.to_lowercase();
        let literal: Option<IpAddr> = unbracketed(&name).parse().ok();
        self.hosts.contains(&name) || (self.any_host && literal.is_none_or(is_public_address))
    }

    /// The body of a 200, after the redirects.
    ///
    /// # Errors
    /// [`EgressError`] with the reason; nothing of what went wrong below is told.
    pub async fn get(&self, target: &str, options: GetOptions) -> Result<Fetched, EgressError> {
        let asked = Url::parse(target).ok();
        let mut entry = LogEntry {
            host: asked
                .as_ref()
                .and_then(Url::host_str)
                .unwrap_or_default()
                .into(),
            path: asked.map_or_else(String::new, |url| url.path().chars().take(200).collect()),
            outcome: "ok",
            status: None,
            bytes: None,
        };
        let result = if self.enabled() {
            tokio::time::timeout(self.options.timeout, self.follow(target, &options))
                .await
                .unwrap_or_else(|_| Err(EgressErrorCode::Timeout.into()))
        } else {
            Err(EgressErrorCode::NetworkDisabled.into())
        };
        match &result {
            Ok(found) => (entry.status, entry.bytes) = (Some(found.status), Some(found.body.len())),
            Err(error) => (entry.outcome, entry.status) = (error.code.as_str(), error.status),
        }
        (self.options.log)(&entry);
        result
    }

    fn check(&self, url: Url) -> Result<Url, EgressError> {
        if url.scheme() != "https" {
            return Err(EgressErrorCode::NotHttps.into());
        }
        // `port` is `None` for 443.
        if !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
            return Err(EgressErrorCode::InvalidUrl.into());
        }
        if !self.any_host && !url.host_str().is_some_and(|host| self.hosts.contains(host)) {
            return Err(EgressErrorCode::HostNotAllowed.into());
        }
        Ok(url)
    }

    async fn address(&self, url: &Url) -> Result<IpAddr, EgressError> {
        let host = url.host_str().ok_or(EgressErrorCode::InvalidUrl)?;
        // With any host, an address written in the url is judged as it is: no name to resolve.
        let literal: Option<IpAddr> = unbracketed(host).parse().ok();
        let addresses = match literal.filter(|_| self.any_host) {
            Some(address) => vec![address],
            None => self
                .options
                .network
                .resolve(host)
                .await
                .map_err(|_| EgressErrorCode::Failed)?,
        };
        // One inward answer condemns the name: which one a connection would use is not ours to
        // choose.
        match addresses.first() {
            Some(first) if addresses.iter().all(|ip| is_public_address(*ip)) => Ok(*first),
            _ => Err(EgressErrorCode::AddressNotAllowed.into()),
        }
    }

    async fn follow(&self, target: &str, options: &GetOptions) -> Result<Fetched, EgressError> {
        let parsed = Url::parse(target).map_err(|_| EgressErrorCode::InvalidUrl)?;
        let mut url = self.check(parsed)?;
        let first_host = url.host_str().map(str::to_owned);
        let mut hop = 0;
        loop {
            let secrets = url.host_str() == first_host.as_deref();
            let request = Request {
                address: self.address(&url).await?,
                headers: headers(options, secrets),
                url: url.clone(),
            };
            let response = self
                .options
                .network
                .send(request)
                .await
                .map_err(|()| EgressErrorCode::Failed)?;
            let redirect = matches!(response.status, 301 | 302 | 303 | 307 | 308);
            match response.headers.get(header::LOCATION) {
                Some(location) if redirect => {
                    if hop >= self.options.max_redirects {
                        return Err(EgressErrorCode::TooManyRedirects.into());
                    }
                    let next = location.to_str().ok().and_then(|to| url.join(to).ok());
                    url = self.check(next.ok_or(EgressErrorCode::InvalidUrl)?)?;
                    hop += 1;
                }
                _ => {
                    let cap = options.max_bytes.unwrap_or(self.options.max_bytes);
                    return read(url, response, cap).await;
                }
            }
        }
    }
}

fn headers(options: &GetOptions, secrets: bool) -> Vec<(String, String)> {
    // Later ones replace earlier ones, as the spread in Node does.
    let mut headers: Vec<(String, String)> = Vec::new();
    let base = [("user-agent".to_owned(), "centurion-import".to_owned())];
    let identity = [("accept-encoding".to_owned(), "identity".to_owned())];
    let secret = options.secret_headers.iter().filter(|_| secrets);
    for (name, value) in base
        .iter()
        .chain(&options.headers)
        .chain(&identity)
        .chain(secret)
    {
        let name = name.to_lowercase();
        headers.retain(|(known, _)| *known != name);
        headers.push((name, value.clone()));
    }
    headers
}

async fn read(url: Url, mut response: Response, cap: usize) -> Result<Fetched, EgressError> {
    let status = response.status;
    if status != 200 {
        return Err(EgressError {
            code: EgressErrorCode::BadStatus,
            status: Some(status),
        });
    }
    let text = |name| {
        response
            .headers
            .get(name)
            .and_then(|value| value.to_str().ok())
    };
    if text(header::CONTENT_ENCODING).is_some_and(|encoding| encoding != "identity") {
        return Err(EgressErrorCode::UnsupportedEncoding.into());
    }
    let declared = text(header::CONTENT_LENGTH).and_then(|value| value.parse::<usize>().ok());
    if declared.is_some_and(|length| length > cap) {
        return Err(EgressErrorCode::TooLarge.into());
    }
    let content_type = text(header::CONTENT_TYPE).unwrap_or_default().to_owned();
    let mut body = Vec::new();
    while let Some(chunk) = response.body.next().await {
        let chunk = chunk.map_err(|()| EgressErrorCode::Failed)?;
        if body.len() + chunk.len() > cap {
            return Err(EgressErrorCode::TooLarge.into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Fetched {
        url: url.into(),
        status,
        content_type,
        body,
    })
}
