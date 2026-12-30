//! The SPA, `/api/health` and the plugin repository against what Node answers (WO-1365). The tests
//! that start Node need the packages built: `npm run typecheck`, then
//! `cargo test --test public_site -- --ignored`.

mod support;

use std::{
    fmt::Write as _,
    io::{BufRead, BufReader},
    net::SocketAddr,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

use reqwest::{header::HeaderMap, Method};

const PUBLIC_URL: &str = "https://centurion.example";
const REPO_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");

/// A scratch directory with a small built app, removed at the end.
struct Dist(PathBuf);

impl Dist {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("prdm-site-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("assets")).unwrap();
        let index = "<!doctype html><head><meta name=\"csp-nonce\" content=\"\" /></head>";
        std::fs::write(root.join("index.html"), index).unwrap();
        let script = "console.log('centurion');\n".repeat(100);
        std::fs::write(root.join("assets/index-a1b2.js"), script).unwrap();
        std::fs::write(root.join("assets/style-c3.css"), "body{}").unwrap();
        std::fs::write(root.join("favicon.svg"), "<svg/>").unwrap();
        std::fs::write(root.join("a b.txt"), "spaces").unwrap();
        Self(root)
    }
}

impl Drop for Dist {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The Node server with no database: enough for what needs no session.
struct Node {
    child: Child,
    address: SocketAddr,
    commit: String,
}

impl Node {
    fn start(dist: &Path) -> Self {
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/support/node_site.mjs");
        let mut child = Command::new("node")
            .arg(script)
            .arg(dist)
            .arg(PUBLIC_URL)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("node runs");
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let (port, commit) = line.trim().split_once(' ').expect("node started");
        Self {
            child,
            address: format!("127.0.0.1:{port}").parse().unwrap(),
            commit: commit.to_owned(),
        }
    }
}

impl Drop for Node {
    fn drop(&mut self) {
        // Closing its stdin lets it remove what it created.
        drop(self.child.stdin.take());
        let _ = self.child.wait();
    }
}

/// The gateway with the flag on, in front of `node`. Nothing here connects to a database.
async fn gateway(node: SocketAddr, dist: &Path) -> SocketAddr {
    gateway_with(node, dist, &[]).await
}

async fn gateway_with(node: SocketAddr, dist: &Path, extra: &'static [(&str, &str)]) -> SocketAddr {
    let dist = dist.to_str().unwrap().to_owned();
    let config = prdm_server::config::Config::from_vars(|name| {
        Some(match name {
            "PRDM_GATEWAY_LISTEN" => "127.0.0.1:0".into(),
            "PRDM_GATEWAY_UPSTREAM" => format!("http://{node}"),
            "PRDM_GATEWAY_STATIC" => "1".into(),
            "PRDM_GATEWAY_APP_DIST" => dist.clone(),
            "PRDM_GATEWAY_PLUGINS_DIR" => format!("{REPO_ROOT}/plugins"),
            "DATABASE_URL" => "postgres://prdm_app:x@127.0.0.1:1/prdm".into(),
            "BETTER_AUTH_SECRET" => "s".repeat(32),
            "PRDM_PUBLIC_URL" => PUBLIC_URL.into(),
            "FALKORDB_PASSWORD" => "x".into(),
            "NODE_ENV" => "production".into(),
            _ => {
                return extra
                    .iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| (*value).into())
            }
        })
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

struct Answer {
    status: u16,
    headers: HeaderMap,
    body: Vec<u8>,
}

/// Sends the path as written: `reqwest` would resolve `..`.
async fn ask(address: SocketAddr, method: Method, path: &str, extra: &[(&str, &str)]) -> Answer {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    let mut request = format!("{method} {path} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n");
    for (name, value) in extra {
        write!(request, "{name}: {value}\r\n").unwrap();
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.unwrap();
    let end = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = std::str::from_utf8(&raw[..end]).unwrap();
    let mut lines = head.split("\r\n");
    let status = lines.next().unwrap()[9..12].parse().unwrap();
    let mut headers = HeaderMap::new();
    for line in lines {
        let (name, value) = line.split_once(": ").unwrap();
        headers.append(
            reqwest::header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
            value.parse().unwrap(),
        );
    }
    let mut body = raw[end + 4..].to_vec();
    if headers.get("transfer-encoding").is_some() {
        body = dechunk(&body);
    }
    Answer {
        status,
        headers,
        body,
    }
}

fn dechunk(mut raw: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    while let Some(end) = raw.windows(2).position(|w| w == b"\r\n") {
        let size = usize::from_str_radix(std::str::from_utf8(&raw[..end]).unwrap(), 16).unwrap();
        if size == 0 {
            break;
        }
        body.extend_from_slice(&raw[end + 2..end + 2 + size]);
        raw = &raw[end + 4 + size..];
    }
    body
}

/// The headers that decide what a browser does, with the nonce blanked out.
fn telling(answer: &Answer) -> Vec<(&'static str, String)> {
    [
        "content-type",
        "cache-control",
        "etag",
        "last-modified",
        "content-encoding",
        "content-security-policy",
        "x-content-type-options",
        "referrer-policy",
        "strict-transport-security",
    ]
    .into_iter()
    .filter_map(|name| {
        let mut value = answer.headers.get(name)?.to_str().unwrap().to_owned();
        if let Some(start) = value.find("'nonce-") {
            let from = start + "'nonce-".len();
            let to = from + value[from..].find('\'').unwrap();
            assert_eq!(to - from, 24, "a 16 byte nonce in {value}");
            value.replace_range(from..to, "");
        }
        Some((name, value))
    })
    .collect()
}

fn nonce_of(answer: &Answer) -> &str {
    let policy = answer.headers["content-security-policy"].to_str().unwrap();
    let rest = &policy[policy.find("'nonce-").unwrap() + 7..];
    &rest[..rest.find('\'').unwrap()]
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the packages built, see the top of this file"]
async fn the_spa_and_health_are_answered_as_node_does() {
    let dist = Dist::new("spa");
    let node = Node::start(&dist.0);
    let gateway = gateway(node.address, &dist.0).await;
    let paths = [
        "/",
        "/index.html",
        "/login",
        "/o/acme/p/web/arbol/PRD-1?x=1",
        "/o/acme/",
        "/nope",
        "/assets/index-a1b2.js",
        "/assets/style-c3.css",
        "/assets/gone.js",
        "/assets",
        "/favicon.svg",
        "/a%20b.txt",
        "/assets/..%2f..%2fetc/passwd",
        "/api",
        "/api/health",
        "/api/health/turns",
        "/api/nope",
        "/plugins/centurion.git/HEAD",
    ];
    for path in paths {
        for method in [Method::GET, Method::HEAD] {
            let expected = ask(node.address, method.clone(), path, &[]).await;
            let actual = ask(gateway, method.clone(), path, &[]).await;
            let context = format!("{method} {path}");
            assert_eq!(actual.status, expected.status, "{context}");
            assert_eq!(telling(&actual), telling(&expected), "{context}");
            let shell = actual.body.starts_with(b"<!doctype")
                && expected.headers["cache-control"] == "no-cache";
            if shell {
                let filled = |answer: &Answer| {
                    String::from_utf8_lossy(&answer.body).replace(nonce_of(answer), "")
                };
                assert_eq!(filled(&actual), filled(&expected), "{context}");
            } else {
                assert_eq!(actual.body, expected.body, "{context}");
            }
        }
    }
    // Node answers 500 to an encoded way out of the directory: here it is one more unknown page.
    let out = ask(
        gateway,
        Method::GET,
        "/assets/%2e%2e/%2e%2e/etc/passwd",
        &[],
    )
    .await;
    assert_eq!(out.status, 404);
    assert!(out.body.starts_with(b"<!doctype"));
    // The page carries the nonce its own policy allows.
    let page = ask(gateway, Method::GET, "/", &[]).await;
    let meta = format!("content=\"{}\"", nonce_of(&page));
    assert!(String::from_utf8_lossy(&page.body).contains(&meta));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the packages built, see the top of this file"]
async fn assets_are_compressed_and_revalidated_as_node_does() {
    let dist = Dist::new("cache");
    let node = Node::start(&dist.0);
    let gateway = gateway(node.address, &dist.0).await;
    let path = "/assets/index-a1b2.js";
    let plain = ask(node.address, Method::GET, path, &[]).await;
    let etag = plain.headers["etag"].to_str().unwrap().to_owned();
    let modified = plain.headers["last-modified"].to_str().unwrap().to_owned();
    for encoding in ["br", "gzip"] {
        let extra = [("accept-encoding", encoding)];
        for address in [node.address, gateway] {
            let answer = ask(address, Method::GET, path, &extra).await;
            assert_eq!(answer.headers["content-encoding"], encoding);
            assert!(answer.body.len() < plain.body.len());
        }
    }
    for extra in [
        [("if-none-match", etag.as_str())],
        [("if-modified-since", modified.as_str())],
        [("if-none-match", "W/\"0-0\"")],
    ] {
        let expected = ask(node.address, Method::GET, path, &extra).await;
        let actual = ask(gateway, Method::GET, path, &extra).await;
        assert_eq!(actual.status, expected.status, "{extra:?}");
        assert_eq!(actual.body, expected.body, "{extra:?}");
    }
}

fn git(directory: &Path, args: &[&str]) -> (bool, String) {
    let output = Command::new("git")
        .current_dir(directory)
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .expect("git runs");
    let text = [output.stdout, output.stderr].concat();
    (
        output.status.success(),
        String::from_utf8_lossy(&text).trim().to_owned(),
    )
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the packages built, see the top of this file"]
async fn the_plugin_repository_is_the_one_node_builds_and_is_read_only() {
    let dist = Dist::new("plugins");
    let node = Node::start(&dist.0);
    let gateway = gateway(node.address, &dist.0).await;
    let url = format!("http://{gateway}/plugins/centurion.git");
    let scratch = dist.0.clone();

    let commit = node.commit.clone();
    tokio::task::spawn_blocking(move || {
        for protocol in ["protocol.version=0", "protocol.version=2"] {
            let (ok, refs) = git(&scratch, &["-c", protocol, "ls-remote", &url]);
            assert!(ok, "{refs}");
            assert!(
                refs.contains(&format!("{commit}\trefs/heads/main")),
                "{refs}"
            );
        }
        let (ok, out) = git(&scratch, &["clone", "--quiet", &url, "clone"]);
        assert!(ok, "{out}");
        let clone = scratch.join("clone");
        assert_eq!(git(&clone, &["rev-parse", "HEAD"]).1, commit);
        let manifest = clone.join("centurion/.claude-plugin/plugin.json");
        let manifest = std::fs::read_to_string(manifest).unwrap();
        assert!(manifest.contains(PUBLIC_URL));
        let (ok, out) = git(&clone, &["push", "origin", "HEAD:refs/heads/x"]);
        assert!(!ok && out.contains("403"), "{out}");
    })
    .await
    .unwrap();

    for (method, path, extra) in [
        (Method::GET, "info/refs?service=git-receive-pack", vec![]),
        (Method::GET, "info/refs", vec![]),
        (
            Method::POST,
            "git-receive-pack",
            vec![("content-length", "0")],
        ),
        (
            Method::POST,
            "git-upload-pack",
            vec![("content-length", "0")],
        ),
    ] {
        let path = format!("/plugins/centurion.git/{path}");
        let expected = ask(node.address, method.clone(), &path, &extra).await;
        let actual = ask(gateway, method.clone(), &path, &extra).await;
        assert_eq!(actual.status, expected.status, "{method} {path}");
        assert_eq!(actual.body, expected.body, "{method} {path}");
    }
}

#[tokio::test]
async fn health_is_down_when_node_is() {
    let dist = Dist::new("down");
    let gateway = gateway("127.0.0.1:1".parse().unwrap(), &dist.0).await;

    let health = ask(gateway, Method::GET, "/api/health", &[]).await;
    assert_eq!(health.status, 503);
    let page = ask(gateway, Method::GET, "/login", &[]).await;
    assert_eq!(page.status, 200);
}

#[tokio::test]
async fn without_the_flag_everything_is_forwarded() {
    let upstream = axum::Router::new().fallback(|| async { "node" });
    let upstream = support::serve(upstream).await;
    let gateway = support::gateway(upstream, false).await;
    for path in ["/", "/api/health", "/plugins/centurion.git/info/refs"] {
        let answer = ask(gateway, Method::GET, path, &[]).await;
        assert_eq!(answer.body, b"node", "{path}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn with_its_own_health_the_gateway_answers_without_node() {
    let dist = Dist::new("own-health");
    // Nothing listens there.
    let gone: SocketAddr = "127.0.0.1:1".parse().unwrap();
    let asking = gateway(gone, &dist.0).await;
    assert_eq!(
        ask(asking, Method::GET, "/api/health", &[]).await.status,
        503
    );
    let own = gateway_with(gone, &dist.0, &[("PRDM_GATEWAY_HEALTH", "1")]).await;
    for (path, body) in [
        ("/api/health", r#"{"status":"ok"}"#),
        ("/api/health/turns", r#"{"busy":false}"#),
    ] {
        let answer = ask(own, Method::GET, path, &[]).await;
        assert_eq!(
            (answer.status, answer.body.as_slice()),
            (200, body.as_bytes())
        );
    }
}
