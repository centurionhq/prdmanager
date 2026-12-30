//! The bare repository published as the plugin marketplace (`plugins/build-plugin-repo.ts`): the
//! `plugins/` committed at HEAD, as one commit whose sha only depends on that content and the public
//! URL, so it is the one Node builds.

use std::{
    fs,
    io::Write,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use reqwest::Url;
use serde_json::Value;

const MANIFEST: &str = "centurion/.claude-plugin/plugin.json";
const COMMIT_MESSAGE: &str = "centurion plugin marketplace\n";
const IDENTITY: [(&str, &str); 6] = [
    ("GIT_AUTHOR_NAME", "Centurion"),
    ("GIT_AUTHOR_EMAIL", "plugins@centurion.invalid"),
    ("GIT_AUTHOR_DATE", "1767225600 +0000"),
    ("GIT_COMMITTER_NAME", "Centurion"),
    ("GIT_COMMITTER_EMAIL", "plugins@centurion.invalid"),
    ("GIT_COMMITTER_DATE", "1767225600 +0000"),
];

/// The only environment a git process of the plugin server gets: no user or system configuration
/// (so no hooks or filters), no inherited `GIT_DIR` and none of the secrets of the server.
pub(super) fn isolated_env() -> [(&'static str, String); 7] {
    let path = std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into());
    [
        ("PATH", path),
        ("HOME", "/dev/null".into()),
        ("XDG_CONFIG_HOME", "/dev/null".into()),
        ("GIT_CONFIG_NOSYSTEM", "1".into()),
        ("GIT_CONFIG_GLOBAL", "/dev/null".into()),
        ("GIT_ATTR_NOSYSTEM", "1".into()),
        ("LC_ALL", "C".into()),
    ]
}

fn git(args: &[&str], input: &[u8], extra: &[(&str, &str)]) -> Result<Vec<u8>, String> {
    let failed = |error: std::io::Error| format!("git cannot run: {error}");
    let mut child = Command::new("git")
        .args(args)
        .env_clear()
        .envs(isolated_env())
        .envs(extra.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(failed)?;
    if let Some(mut stdin) = child.stdin.take() {
        // Git may exit without reading it all; its status says so.
        let _ = stdin.write_all(input);
    }
    let output = child.wait_with_output().map_err(failed)?;
    if !output.status.success() {
        return Err(format!(
            "git {}: {}",
            args.join(" "),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

fn line(output: Vec<u8>) -> Result<String, String> {
    let text = String::from_utf8(output).map_err(|_| "git wrote no text")?;
    Ok(text.trim_end_matches('\n').to_owned())
}

/// Never served, even if someone committed them.
fn is_unpublished(name: &str) -> bool {
    let swap = name.starts_with('.')
        && name
            .rsplit_once(".sw")
            .is_some_and(|(_, end)| matches!(end.as_bytes(), [b'a'..=b'p']));
    swap || name == ".git"
        || name == ".DS_Store"
        || name == ".env"
        || name.starts_with(".env.")
        || name.ends_with('~')
}

struct Published {
    path: String,
    mode: &'static str,
    content: Vec<u8>,
}

/// The files of `plugins` as committed at HEAD: never the working tree.
fn committed(plugins: &Path) -> Result<Vec<Published>, String> {
    let directory = plugins
        .to_str()
        .ok_or("the path of plugins/ is not UTF-8")?;
    let read = |args: &[&str]| {
        let base = ["--no-replace-objects", "-C", directory];
        git(&[&base, args].concat(), b"", &[("GIT_NO_LAZY_FETCH", "1")])
    };
    let head = line(read(&["rev-parse", "--verify", "HEAD^{commit}"])?)?;
    let prefix = line(read(&["rev-parse", "--show-prefix"])?)?;
    let tree = format!("{head}:{prefix}");
    let listing = read(&["ls-tree", "-r", "-z", "--full-tree", &tree])?;
    let listing = String::from_utf8(listing).map_err(|_| "a file name is not UTF-8")?;

    let mut files = Vec::new();
    for entry in listing.split('\0').filter(|entry| !entry.is_empty()) {
        let (meta, path) = entry.split_once('\t').ok_or("unexpected ls-tree output")?;
        if path.split('/').any(is_unpublished) {
            continue;
        }
        let mut meta = meta.split(' ');
        let mode = match meta.next() {
            Some("100644") => "100644",
            Some("100755") => "100755",
            _ => return Err(format!("plugins/{path} is not a regular file")),
        };
        let sha = meta.nth(1).ok_or("unexpected ls-tree output")?;
        files.push(Published {
            path: path.to_owned(),
            mode,
            content: read(&["cat-file", "blob", sha])?,
        });
    }
    Ok(files)
}

/// The manifest with this server as the default of `userConfig.server_url`.
fn with_server_url(content: &[u8], public_url: &Url) -> Result<Vec<u8>, String> {
    let mut manifest: Value =
        serde_json::from_slice(content).map_err(|error| format!("{MANIFEST}: {error}"))?;
    let Some(server_url) = manifest
        .pointer_mut("/userConfig/server_url")
        .and_then(Value::as_object_mut)
    else {
        return Ok(content.to_vec());
    };
    let mut url = public_url.clone();
    // Without credentials; a URL that cannot hold them has none to drop.
    let _ = url.set_username("");
    let _ = url.set_password(None);
    let url = url.as_str().trim_end_matches('/');
    server_url.insert("default".into(), url.into());
    let mut text = serde_json::to_string_pretty(&manifest).map_err(|error| error.to_string())?;
    text.push('\n');
    Ok(text.into_bytes())
}

fn build(plugins: &Path, repo: &str, public_url: &Url) -> Result<(), String> {
    let files = committed(plugins)?;
    // An empty template: no sample hooks end up in the served repository.
    let init = [
        "init",
        "--quiet",
        "--bare",
        "--template=",
        "--initial-branch=main",
        repo,
    ];
    git(&init, b"", &IDENTITY)?;
    let in_repo =
        |args: &[&str], input: &[u8]| git(&[&["--git-dir", repo], args].concat(), input, &IDENTITY);
    let mut index = Vec::new();
    for file in files {
        let content = if file.path == MANIFEST {
            with_server_url(&file.content, public_url)?
        } else {
            file.content
        };
        let hash = ["hash-object", "-w", "--stdin", "--no-filters"];
        let sha = line(in_repo(&hash, &content)?)?;
        index.extend(format!("{} {sha}\t{}\0", file.mode, file.path).into_bytes());
    }
    in_repo(&["update-index", "--add", "-z", "--index-info"], &index)?;
    let tree = line(in_repo(&["write-tree"], b"")?)?;
    let commit = line(in_repo(&["commit-tree", &tree], COMMIT_MESSAGE.as_bytes())?)?;
    in_repo(&["update-ref", "refs/heads/main", &commit], b"")?;
    fs::remove_file(Path::new(repo).join("index")).map_err(|error| error.to_string())
}

/// Builds the repository anew and returns where it is. The directory is one per listening port, so a
/// restart replaces it instead of piling up another; one that is someone else's is not used.
pub(super) fn prepare(plugins: &Path, public_url: &Url, port: u16) -> Result<PathBuf, String> {
    let name = if port == 0 {
        // Only tests listen on any port: each gets its own.
        format!("prdm-gateway-plugins-{}", uuid::Uuid::new_v4())
    } else {
        format!("prdm-gateway-plugins-{port}")
    };
    let work = std::env::temp_dir().join(name);
    // What cannot be removed makes the creation fail.
    let _ = fs::remove_dir_all(&work);
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&work)
        .map_err(|error| format!("{}: {error}", work.display()))?;
    let repo = work.join("centurion.git");
    let path = repo.to_str().ok_or("the temporary path is not UTF-8")?;
    build(plugins, path, public_url).inspect_err(|_| {
        let _ = fs::remove_dir_all(&work);
    })?;
    Ok(repo)
}
