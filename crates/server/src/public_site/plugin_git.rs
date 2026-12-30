//! Read-only git smart HTTP for the plugin repository (`api/plugin-git.ts`): the two `upload-pack`
//! endpoints a clone needs and a 403 for what would write. Public, so it is defensive instead: fixed
//! routes (no request value becomes a path or an argument), no shell, bounded body, output, runtime
//! and concurrency, and a limit per address.

use std::{
    io::Read,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use axum::{
    body::{Body, Bytes},
    extract::{ConnectInfo, Request, State},
    http::{header, HeaderMap, HeaderValue, Method},
    response::{IntoResponse, Response},
    routing::{get, post},
    Router,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::Semaphore,
};

use super::plugin_repo::isolated_env;
use crate::{auth::Windows, error::ApiError, forwarded};

const ADVERTISE: &str = "/plugins/centurion.git/info/refs";
const UPLOAD_PACK: &str = "/plugins/centurion.git/git-upload-pack";
const RECEIVE_PACK: &str = "/plugins/centurion.git/git-receive-pack";

/// A fetch request is a list of object ids; even a large negotiation stays far below this.
const MAX_REQUEST_BYTES: usize = 1024 * 1024;
const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(30);
const MAX_CONCURRENT: usize = 8;
/// A clone costs about three requests, and a whole team can share one address.
const MAX_REQUESTS: u32 = 300;
const WINDOW: Duration = Duration::from_secs(15 * 60);
const READ_ONLY: &str = "this repository is read-only";

struct Repo {
    directory: PathBuf,
    running: Semaphore,
    requests: Mutex<Windows<IpAddr>>,
    trust_proxy: bool,
}

pub(super) fn serves(method: &Method, path: &str) -> bool {
    match path {
        ADVERTISE => method == Method::GET,
        UPLOAD_PACK | RECEIVE_PACK => method == Method::POST,
        _ => false,
    }
}

pub(super) fn router(directory: PathBuf, trust_proxy: bool) -> Router {
    Router::new()
        .route(ADVERTISE, get(advertise))
        .route(UPLOAD_PACK, post(upload))
        .route(RECEIVE_PACK, post(receive))
        .with_state(Arc::new(Repo {
            directory,
            running: Semaphore::new(MAX_CONCURRENT),
            requests: Mutex::default(),
            trust_proxy,
        }))
}

/// Counts the request; over the limit, the 429 with its `retry-after`.
fn limit(repo: &Repo, request: &Request) -> Result<(), Response> {
    let Some(ConnectInfo(peer)) = request.extensions().get::<ConnectInfo<SocketAddr>>() else {
        return Err(ApiError::internal("the peer's address is unknown").into_response());
    };
    let address = forwarded::client_ip(request.headers(), peer.ip(), repo.trust_proxy);
    let now = Instant::now();
    let mut requests = repo.requests.lock().unwrap_or_else(PoisonError::into_inner);
    if requests.count(address, now, MAX_REQUESTS, WINDOW) {
        return Ok(());
    }
    let mut refused = ApiError::rate_limited().into_response();
    let seconds = HeaderValue::from(requests.seconds_left(&address, now, WINDOW));
    refused.headers_mut().insert(header::RETRY_AFTER, seconds);
    Err(refused)
}

/// `Git-Protocol`, if it is what `gitprotocol-http` allows; anything else is dropped.
fn git_protocol(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get("git-protocol")?.to_str().ok()?;
    let mut items = value.split(':');
    let version = matches!(items.next()?, "version=0" | "version=1" | "version=2");
    let plain = |text: &str, more: &[u8]| {
        !text.is_empty()
            && text.bytes().all(|byte| {
                byte.is_ascii_lowercase()
                    || byte.is_ascii_digit()
                    || byte == b'-'
                    || more.contains(&byte)
            })
    };
    let rest: Vec<&str> = items.collect();
    let valid = rest.len() <= 8
        && rest.iter().all(|item| match item.split_once('=') {
            Some((key, value)) => plain(key, b"") && plain(value, b"._"),
            None => plain(item, b""),
        });
    (version && valid).then_some(value)
}

/// `git upload-pack --stateless-rpc`. A failure that still wrote something is passed through, as
/// `git http-backend` does: that is how protocol v0 ends a shallow round.
async fn upload_pack(
    repo: &Repo,
    flags: &[&str],
    protocol: Option<&str>,
    input: Vec<u8>,
) -> Result<Vec<u8>, ApiError> {
    let _running = repo
        .running
        .try_acquire()
        .map_err(|_| ApiError::rate_limited())?;
    let mut child = tokio::process::Command::new("git")
        .args(["upload-pack", "--strict", "--stateless-rpc"])
        .args(flags)
        .arg(&repo.directory)
        .env_clear()
        .envs(isolated_env())
        .envs(protocol.map(|value| ("GIT_PROTOCOL", value)))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        // A request that is abandoned or too slow takes its git with it.
        .kill_on_drop(true)
        .spawn()
        .map_err(ApiError::internal)?;
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(ApiError::internal("git has no pipes"));
    };
    let run = async {
        let write = async move {
            // Git may exit before reading it all; its status says so.
            let _ = stdin.write_all(&input).await;
        };
        let read = async {
            let mut output = Vec::new();
            let mut limited = stdout.take(MAX_RESPONSE_BYTES + 1);
            limited.read_to_end(&mut output).await.map(|_| output)
        };
        let ((), output) = tokio::join!(write, read);
        let output = output?;
        if output.len() as u64 > MAX_RESPONSE_BYTES {
            return Err(std::io::Error::other("upload-pack wrote too much"));
        }
        Ok((child.wait().await?, output))
    };
    let (status, output) = tokio::time::timeout(TIMEOUT, run)
        .await
        .map_err(ApiError::internal)?
        .map_err(ApiError::internal)?;
    match status.code() {
        Some(0) => Ok(output),
        Some(_) if !output.is_empty() => Ok(output),
        Some(_) => Err(ApiError::validation("invalid upload-pack request")),
        None => Err(ApiError::internal("upload-pack was killed")),
    }
}

fn send_git(content_type: &'static str, body: Vec<u8>) -> Response {
    let headers = [
        (header::CACHE_CONTROL, "no-cache"),
        (header::CONTENT_TYPE, content_type),
    ];
    (headers, body).into_response()
}

async fn advertise(State(repo): State<Arc<Repo>>, request: Request) -> Response {
    if let Err(refused) = limit(&repo, &request) {
        return refused;
    }
    let query = request.uri().query().unwrap_or_default();
    let mut services = form_urlencoded::parse(query.as_bytes()).filter(|(key, _)| key == "service");
    let service = services.next().map(|(_, value)| value);
    if service.as_deref() != Some("git-upload-pack") || services.next().is_some() {
        return ApiError::forbidden_because(READ_ONLY).into_response();
    }
    let protocol = git_protocol(request.headers());
    let refs = match upload_pack(&repo, &["--advertise-refs"], protocol, Vec::new()).await {
        Ok(refs) => refs,
        Err(error) => return error.into_response(),
    };
    // As `git http-backend`: protocol v2 has no `# service=` preamble.
    let preamble: &[u8] = if protocol.is_some_and(|value| value.starts_with("version=2")) {
        b""
    } else {
        b"001e# service=git-upload-pack\n0000"
    };
    send_git(
        "application/x-git-upload-pack-advertisement",
        [preamble, &refs].concat(),
    )
}

/// The whole body, if it arrives within `within`: anyone can ask, so nobody may trickle it forever.
async fn read_body(body: Body, within: Duration) -> Result<Bytes, ApiError> {
    tokio::time::timeout(within, axum::body::to_bytes(body, MAX_REQUEST_BYTES))
        .await
        .map_err(|_| ApiError::request_timeout())?
        .map_err(|_| too_large())
}

fn too_large() -> ApiError {
    ApiError::payload_too_large("request body exceeds the allowed limit for this endpoint")
}

fn decode(headers: &HeaderMap, body: Bytes) -> Result<Vec<u8>, ApiError> {
    let encoding = headers
        .get(header::CONTENT_ENCODING)
        .map(HeaderValue::as_bytes);
    match encoding {
        None | Some(b"identity") => Ok(body.into()),
        Some(b"gzip" | b"x-gzip") => {
            let mut decoded = Vec::new();
            flate2::read::MultiGzDecoder::new(body.as_ref())
                .take(MAX_REQUEST_BYTES as u64 + 1)
                .read_to_end(&mut decoded)
                .map_err(|_| ApiError::validation("invalid gzip body"))?;
            if decoded.len() > MAX_REQUEST_BYTES {
                return Err(too_large());
            }
            Ok(decoded)
        }
        Some(_) => Err(ApiError::validation("unsupported content-encoding")),
    }
}

async fn upload(State(repo): State<Arc<Repo>>, request: Request) -> Response {
    if let Err(refused) = limit(&repo, &request) {
        return refused;
    }
    let (parts, body) = request.into_parts();
    let run = async {
        let body = read_body(body, TIMEOUT).await?;
        let kind = parts.headers.get(header::CONTENT_TYPE);
        if kind.is_none_or(|kind| kind != "application/x-git-upload-pack-request") {
            return Err(ApiError::validation("unsupported content-type"));
        }
        let input = decode(&parts.headers, body)?;
        upload_pack(&repo, &[], git_protocol(&parts.headers), input).await
    };
    match run.await {
        Ok(result) => send_git("application/x-git-upload-pack-result", result),
        Err(error) => error.into_response(),
    }
}

async fn receive(State(repo): State<Arc<Repo>>, request: Request) -> Response {
    if let Err(refused) = limit(&repo, &request) {
        return refused;
    }
    match read_body(request.into_body(), TIMEOUT).await {
        Ok(_) => ApiError::forbidden_because(READ_ONLY).into_response(),
        Err(error) => error.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_body_that_never_ends_is_given_up_on() {
        let never = futures_util::stream::pending::<Result<Bytes, std::io::Error>>();
        let read = read_body(Body::from_stream(never), Duration::from_millis(20));
        let refused = tokio::time::timeout(Duration::from_secs(5), read)
            .await
            .expect("the read ends by itself")
            .unwrap_err()
            .into_response();
        assert_eq!(refused.status(), axum::http::StatusCode::REQUEST_TIMEOUT);
    }
}
