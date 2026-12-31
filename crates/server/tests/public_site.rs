//! The SPA, `/api/health`, the plugin repository and what no route takes (WO-1365). `fixtures/public_site.json`
//! is what Node answered to the same app and paths, recorded before it was deleted (WO-1367).

mod support;

use std::{
    fmt::Write as _,
    net::SocketAddr,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, UNIX_EPOCH},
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
        // The validators are made of the time and the size: the record has these.
        for file in [
            "index.html",
            "assets/index-a1b2.js",
            "assets/style-c3.css",
            "favicon.svg",
            "a b.txt",
        ] {
            let written = std::fs::File::options()
                .write(true)
                .open(root.join(file))
                .unwrap();
            let at = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
            written.set_modified(at).unwrap();
        }
        Self(root)
    }
}

impl Drop for Dist {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The server with the site on. Nothing here connects to a database.
async fn gateway(dist: &Path) -> SocketAddr {
    let dist = dist.to_str().unwrap().to_owned();
    let config = prdm_server::config::Config::from_vars(|name| {
        Some(match name {
            "PRDM_GATEWAY_LISTEN" => "127.0.0.1:0".into(),
            "PRDM_GATEWAY_STATIC" => "1".into(),
            "PRDM_GATEWAY_APP_DIST" => dist.clone(),
            "PRDM_GATEWAY_PLUGINS_DIR" => format!("{REPO_ROOT}/plugins"),
            "DATABASE_URL" => "postgres://prdm_app:x@127.0.0.1:1/prdm".into(),
            "BETTER_AUTH_SECRET" => "s".repeat(32),
            "PRDM_PUBLIC_URL" => PUBLIC_URL.into(),
            "FALKORDB_PASSWORD" => "x".into(),
            "NODE_ENV" => "production".into(),
            _ => return None,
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
async fn each_path_is_answered_as_node_did() {
    let dist = Dist::new("spa");
    let gateway = gateway(&dist.0).await;
    let record: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/public_site.json")).unwrap();
    for expected in record {
        let method: Method = expected["method"].as_str().unwrap().parse().unwrap();
        let path = expected["path"].as_str().unwrap();
        let extra: Vec<(String, String)> =
            serde_json::from_value(expected["with"].clone()).unwrap();
        let extra: Vec<(&str, &str)> = extra
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect();
        let context = format!("{method} {path} {extra:?}");
        let actual = ask(gateway, method.clone(), path, &extra).await;
        assert_eq!(
            u64::from(actual.status),
            expected["status"].as_u64().unwrap(),
            "{context}"
        );
        let headers: serde_json::Map<String, serde_json::Value> = telling(&actual)
            .into_iter()
            .map(|(name, value)| (name.to_owned(), value.into()))
            .collect();
        assert_eq!(
            serde_json::Value::Object(headers),
            expected["headers"],
            "{context}"
        );
        if method != Method::HEAD {
            let mut body = String::from_utf8_lossy(&actual.body).into_owned();
            if body.starts_with("<!doctype") && actual.headers["cache-control"] == "no-cache" {
                body = body.replace(nonce_of(&actual), "");
            }
            assert_eq!(body, expected["body"].as_str().unwrap(), "{context}");
        }
    }
    // Node answered 500 to an encoded way out of the directory: here it is one more unknown page.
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
async fn assets_are_compressed() {
    let dist = Dist::new("cache");
    let gateway = gateway(&dist.0).await;
    let path = "/assets/index-a1b2.js";
    let plain = ask(gateway, Method::GET, path, &[]).await;
    for encoding in ["br", "gzip"] {
        let answer = ask(gateway, Method::GET, path, &[("accept-encoding", encoding)]).await;
        assert_eq!(answer.headers["content-encoding"], encoding);
        assert!(answer.body.len() < plain.body.len());
    }
}

fn git(directory: &Path, args: &[&str]) -> (bool, String) {
    let mut command = Command::new("git");
    // Run from a git hook, `GIT_DIR` and `GIT_INDEX_FILE` name the repository being committed: with
    // them this would write to its index and push from it.
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("GIT_") {
            command.env_remove(name);
        }
    }
    let output = command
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

/// The files under `root`, by path.
fn files(root: &Path, under: &Path, found: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(under).unwrap() {
        let path = entry.unwrap().path();
        if path.ends_with(".git") {
            continue;
        }
        if path.is_dir() {
            files(root, &path, found);
        } else {
            found.push(path.strip_prefix(root).unwrap().to_owned());
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_plugin_repository_has_the_plugins_and_is_read_only() {
    let dist = Dist::new("plugins");
    let gateway = gateway(&dist.0).await;
    let url = format!("http://{gateway}/plugins/centurion.git");
    let scratch = dist.0.clone();

    tokio::task::spawn_blocking(move || {
        for protocol in ["protocol.version=0", "protocol.version=2"] {
            let (ok, refs) = git(&scratch, &["-c", protocol, "ls-remote", &url]);
            assert!(ok, "{refs}");
            assert!(refs.contains("\trefs/heads/main"), "{refs}");
        }
        let (ok, out) = git(&scratch, &["clone", "--quiet", &url, "clone"]);
        assert!(ok, "{out}");
        let clone = scratch.join("clone");
        let plugins = Path::new(REPO_ROOT).join("plugins");
        let (mut sources, mut cloned) = (Vec::new(), Vec::new());
        files(&plugins, &plugins, &mut sources);
        files(&clone, &clone, &mut cloned);
        for file in &sources {
            assert!(
                cloned.iter().any(|one| one.ends_with(file)),
                "{} is not served",
                file.display()
            );
        }
        let manifest = clone.join("centurion/.claude-plugin/plugin.json");
        let manifest = std::fs::read_to_string(manifest).unwrap();
        assert!(manifest.contains(PUBLIC_URL));
        let (ok, out) = git(&clone, &["push", "origin", "HEAD:refs/heads/x"]);
        assert!(!ok && out.contains("403"), "{out}");
    })
    .await
    .unwrap();
}
