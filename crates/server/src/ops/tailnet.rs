//! `prdm-server expose-tailnet [--dry-run|--revert]`, as `scripts/expose-tailnet.mjs` (SDD-136):
//! publishes the local server, and the listener of the design previews on 8443, on the tailnet with
//! `tailscale serve` (HTTPS, never `funnel`), points `.env` at that origin, restarts the unit and
//! verifies; what fails is undone. `.env` is never printed: only the keys it changes.
//!
//! `PRDM_TRUST_PROXY=1` is part of the change: `tailscale serve` is a proxy on this machine, so
//! without it the whole tailnet would share one client address and its rate limits.

use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    env,
    system::{probe, System},
    Result,
};

const KEYS: [&str; 4] = [
    "PRDM_PUBLIC_URL",
    "PRDM_TRUSTED_ORIGINS",
    "PRDM_TRUST_PROXY",
    "PRDM_PREVIEW_URL",
];
const HTTPS_PORT: &str = "443";
const PREVIEW_HTTPS_PORT: &str = "8443";
const ATTEMPTS: u32 = 8;

pub struct Exposure {
    pub env_file: PathBuf,
    /// Where what `--revert` needs is kept; the file the Node script wrote is read the same.
    pub state_file: PathBuf,
    pub unit: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct State {
    version: u32,
    /// Whether this command turned each port on, and so may turn it off.
    serve_added: bool,
    preview_serve_added: bool,
    /// The lines each key had before.
    lines: BTreeMap<String, Vec<String>>,
}

/// One https port of the tailnet and the local port it publishes.
#[derive(Clone)]
struct Publication {
    https: &'static str,
    port: u16,
}

impl Publication {
    fn serve(&self) -> [String; 4] {
        [
            "serve".into(),
            "--bg".into(),
            format!("--https={}", self.https),
            format!("http://127.0.0.1:{}", self.port),
        ]
    }

    fn off(&self) -> [String; 3] {
        [
            "serve".into(),
            format!("--https={}", self.https),
            "off".into(),
        ]
    }
}

#[derive(PartialEq)]
enum Use {
    Free,
    Ours,
    Other,
}

struct EnvFile {
    path: PathBuf,
    content: String,
    mode: u32,
    values: HashMap<String, String>,
}

impl EnvFile {
    fn read(path: &Path) -> Result<Self> {
        let failed = |error| format!("cannot read {}: {error}", path.display());
        let path = fs::canonicalize(path).map_err(failed)?;
        let content = fs::read_to_string(&path).map_err(failed)?;
        let mode = fs::metadata(&path).map_err(failed)?.permissions().mode() & 0o777;
        let values = env::parse(&content);
        Ok(Self {
            path,
            content,
            mode,
            values,
        })
    }

    fn port(&self, key: &str, default: u16) -> Result<u16> {
        match self.values.get(key).filter(|value| !value.is_empty()) {
            None => Ok(default),
            Some(value) => value
                .parse()
                .map_err(|_| format!("{key} is not a port").into()),
        }
    }

    fn publications(&self) -> Result<[Publication; 2]> {
        Ok([
            Publication {
                https: HTTPS_PORT,
                port: self.port("PRDM_SERVER_PORT", 4601)?,
            },
            Publication {
                https: PREVIEW_HTTPS_PORT,
                port: self.port("PRDM_PREVIEW_PORT", 4602)?,
            },
        ])
    }
}

/// Whether `line` sets `key`.
fn sets(line: &str, key: &str) -> bool {
    let line = line.trim_start();
    let line = line.strip_prefix("export ").unwrap_or(line);
    line.split_once('=')
        .is_some_and(|(found, _)| found.trim() == key)
}

fn lines_of(content: &str, key: &str) -> Vec<String> {
    content
        .lines()
        .filter(|line| sets(line, key))
        .map(str::to_owned)
        .collect()
}

/// Puts `replacements` where the lines of `key` are, in order; the lines left over go away, and with
/// none the first is appended. The rest of the file stays byte for byte.
fn replace_key(content: &str, key: &str, replacements: &[String]) -> String {
    let mut seen = 0;
    let mut result = String::new();
    for line in content.split_inclusive('\n') {
        let text = line.trim_end_matches(['\r', '\n']);
        if !sets(text, key) {
            result.push_str(line);
            continue;
        }
        let next = replacements.get(seen.min(replacements.len().saturating_sub(1)));
        seen += 1;
        if let Some(next) = next {
            result.push_str(next);
            result.push_str(&line[text.len()..]);
        }
    }
    if let (0, Some(first)) = (seen, replacements.first()) {
        let eol = if content.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        if !result.is_empty() && !result.ends_with('\n') {
            result.push_str(eol);
        }
        result.push_str(first);
        result.push_str(eol);
    }
    result
}

/// Writes beside and renames: no truncated file, and no copy of the secrets left behind.
fn write_atomic(path: &Path, content: &str, mode: u32) -> Result<()> {
    let mut temporary = path.as_os_str().to_owned();
    temporary.push(format!(".tmp-{}", std::process::id()));
    let temporary = PathBuf::from(temporary);
    let written = (|| {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(mode)
            .open(&temporary)?;
        file.set_permissions(fs::Permissions::from_mode(mode))?;
        file.write_all(content.as_bytes())?;
        fs::rename(&temporary, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    Ok(written?)
}

fn read_state(path: &Path) -> Result<Option<State>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(serde_json::from_str(&text).map_err(|error| {
            format!("unreadable state in {}: {error}", path.display())
        })?)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn run(system: &mut impl System, program: &str, args: &[impl AsRef<str>]) -> Result<String> {
    let args: Vec<&str> = args.iter().map(AsRef::as_ref).collect();
    let output = system.run(program, &args);
    if output.ok {
        return Ok(output.stdout);
    }
    let mut message = format!(
        "`{program} {}` failed: {}",
        args.join(" "),
        output.stderr.trim()
    );
    if message.to_ascii_lowercase().contains("access denied") {
        message.push_str("\nRun `sudo tailscale set --operator=$USER` once, then this again.");
    }
    Err(message.into())
}

fn tailnet_host(system: &mut impl System) -> Result<String> {
    let status: Value = serde_json::from_str(&run(system, "tailscale", &["status", "--json"])?)?;
    if status["BackendState"] != "Running" {
        return Err("Tailscale is not connected: run `tailscale up`".into());
    }
    let host = status["Self"]["DNSName"]
        .as_str()
        .map(|name| name.trim_end_matches('.'))
        .filter(|host| {
            status["CertDomains"]
                .as_array()
                .is_some_and(|domains| domains.iter().any(|domain| domain == host))
        });
    host.map(str::to_owned).ok_or_else(|| {
        "the tailnet has no HTTPS certificates: enable MagicDNS and HTTPS Certificates".into()
    })
}

/// Whether the target of a handler (`http://127.0.0.1:4601`) or of a TCP forward is our local port.
fn reaches(target: &str, port: u16) -> bool {
    let address = target.split_once("://").map_or(target, |(_, rest)| rest);
    Url::parse(&format!("http://{address}")).is_ok_and(|url| {
        matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
            && url.port_or_known_default() == Some(port)
    })
}

/// A funnel on the https port, or on any other that ends in our local port.
fn has_funnel(config: &Value, publication: &Publication) -> bool {
    let foreground = config["Foreground"].as_object().into_iter().flatten();
    std::iter::once(config)
        .chain(foreground.map(|(_, section)| section))
        .any(|section| {
            let allowed = section["AllowFunnel"].as_object().into_iter().flatten();
            allowed.filter(|(_, on)| **on == true).any(|(key, _)| {
                let funnel = key.rsplit_once(':').map_or(key.as_str(), |(_, port)| port);
                if funnel == publication.https {
                    return true;
                }
                let forward = section["TCP"][funnel]["TCPForward"].as_str();
                let handlers = section["Web"][key]["Handlers"].as_object();
                forward
                    .into_iter()
                    .chain(
                        handlers
                            .into_iter()
                            .flatten()
                            .filter_map(|(_, handler)| handler["Proxy"].as_str()),
                    )
                    .any(|target| reaches(target, publication.port))
            })
        })
}

fn serve_state(
    system: &mut impl System,
    host: &str,
    publication: &Publication,
) -> Result<(Use, bool)> {
    let text = run(system, "tailscale", &["serve", "status", "--json"])?;
    let text = if text.trim().is_empty() { "{}" } else { &text };
    let config: Value = serde_json::from_str(text)?;
    let funnel = has_funnel(&config, publication);
    let tcp = &config["TCP"][publication.https];
    let handlers = &config["Web"][format!("{host}:{}", publication.https)]["Handlers"];
    if tcp.is_null() && handlers.is_null() {
        return Ok((Use::Free, funnel));
    }
    let ours = tcp["HTTPS"] == true
        && handlers.as_object().is_some_and(|map| map.len() == 1)
        && handlers["/"]["Proxy"] == format!("http://127.0.0.1:{}", publication.port);
    Ok((if ours { Use::Ours } else { Use::Other }, funnel))
}

async fn restart_and_check(system: &mut impl System, unit: &str, port: u16) -> Result<()> {
    run(system, "systemctl", &["--user", "restart", unit])?;
    run(system, "systemctl", &["--user", "status", unit])?;
    let url = format!("http://127.0.0.1:{port}/api/health");
    probe(system, &url, ATTEMPTS, |status| status == 200).await
}

/// The new value of every key, for the origin of this machine in the tailnet.
fn plan(env: &EnvFile, host: &str) -> (String, [(&'static str, String); 4]) {
    let origin = format!("https://{host}");
    let mut origins: Vec<&str> = Vec::new();
    let current = env.values.get("PRDM_TRUSTED_ORIGINS");
    let current = current.map_or("", String::as_str).split(',').map(str::trim);
    for item in current.chain([origin.as_str()]) {
        if !item.is_empty() && !origins.contains(&item) {
            origins.push(item);
        }
    }
    let next = [
        (KEYS[0], origin.clone()),
        (KEYS[1], origins.join(",")),
        (KEYS[2], "1".to_owned()),
        (KEYS[3], format!("{origin}:{PREVIEW_HTTPS_PORT}")),
    ];
    (origin, next)
}

impl Exposure {
    /// # Errors
    /// If the tailnet or its ports cannot take the server, or a step fails; what was changed is
    /// undone first.
    pub async fn expose(&self, system: &mut impl System, dry: bool) -> Result<()> {
        let env = EnvFile::read(&self.env_file)?;
        let server_host = env.values.get("PRDM_SERVER_HOST").map(String::as_str);
        if !matches!(
            server_host,
            None | Some("" | "127.0.0.1" | "localhost" | "::1" | "[::1]")
        ) {
            return Err("PRDM_SERVER_HOST is not a loopback address".into());
        }
        let targets = env.publications()?;
        let port = targets[0].port;
        let host = tailnet_host(system)?;
        let mut free = Vec::new();
        for publication in &targets {
            let (usage, funnel) = serve_state(system, &host, publication)?;
            if funnel {
                return Err(format!(
                    "there is a funnel on port {} or to port {}: turn it off (this never publishes to the internet)",
                    publication.https, publication.port
                )
                .into());
            }
            match usage {
                Use::Other => {
                    return Err(format!(
                        "port {} of tailscale serve is used for something else",
                        publication.https
                    )
                    .into())
                }
                Use::Free => free.push(publication.clone()),
                Use::Ours => {}
            }
        }
        let (origin, next) = plan(&env, &host);
        if dry {
            println!("dry-run: nothing changes. It would:");
            for publication in &free {
                println!("- tailscale {}", publication.serve().join(" "));
            }
            for (key, value) in &next {
                let now = env.values.get(*key).map_or("unset", String::as_str);
                println!("- set {key}={value} in {} (now: {now})", env.path.display());
            }
            println!("- restart {} and verify {origin}", self.unit);
            return Ok(());
        }

        let saved = read_state(&self.state_file)?;
        let mut added = Vec::new();
        for publication in &free {
            if let Err(error) = run(system, "tailscale", &publication.serve()) {
                turn_off(system, &added);
                return Err(error);
            }
            added.push(publication.clone());
        }
        let previous = saved.as_ref().map(serde_json::to_string).transpose()?;
        let applied = self.apply(system, &env, saved, &added, &next).await;
        let applied = match applied {
            Ok(()) => self.verify(system, &host, &origin, &targets).await,
            Err(error) => Err(error),
        };
        if let Err(error) = applied {
            self.undo(system, &env, &added, previous, port).await;
            return Err(error);
        }
        println!("done: {origin} (tailnet only); the web login now only works there");
        Ok(())
    }

    async fn apply(
        &self,
        system: &mut impl System,
        env: &EnvFile,
        saved: Option<State>,
        added: &[Publication],
        next: &[(&str, String)],
    ) -> Result<()> {
        let saved = saved.unwrap_or_default();
        let turned_on = |https| added.iter().any(|publication| publication.https == https);
        // An earlier state knows nothing of keys added since: those are taken from `.env` as it is.
        let mut lines: BTreeMap<String, Vec<String>> = KEYS
            .iter()
            .map(|key| ((*key).to_owned(), lines_of(&env.content, key)))
            .collect();
        lines.extend(saved.lines);
        let state = State {
            version: 1,
            serve_added: saved.serve_added || turned_on(HTTPS_PORT),
            preview_serve_added: saved.preview_serve_added || turned_on(PREVIEW_HTTPS_PORT),
            lines,
        };
        if let Some(directory) = self.state_file.parent() {
            fs::create_dir_all(directory)?;
        }
        write_atomic(&self.state_file, &serde_json::to_string(&state)?, 0o600)?;
        let content = next
            .iter()
            .fold(env.content.clone(), |content, (key, value)| {
                replace_key(&content, key, &[format!("{key}={value}")])
            });
        write_atomic(&env.path, &content, env.mode)?;
        restart_and_check(system, &self.unit, env.publications()?[0].port).await
    }

    async fn verify(
        &self,
        system: &mut impl System,
        host: &str,
        origin: &str,
        targets: &[Publication],
    ) -> Result<()> {
        probe(system, &format!("{origin}/api/health"), ATTEMPTS, |s| {
            s == 200
        })
        .await?;
        // `/api/auth/*` answers 404 to any host but the one of `PRDM_PUBLIC_URL`.
        let session = format!("{origin}/api/auth/get-session");
        probe(system, &session, ATTEMPTS, |s| s == 200).await?;
        // The previews answer 404 to a link they did not sign: enough to know they are up.
        let preview = format!("{origin}:{PREVIEW_HTTPS_PORT}/d/verificacion/index.html");
        probe(system, &preview, ATTEMPTS, |s| s == 404).await?;
        for publication in targets {
            if serve_state(system, host, publication)?.1 {
                return Err("a funnel is now active".into());
            }
        }
        Ok(())
    }

    /// Leaves everything as it was before this run; every step is tried even if one fails.
    async fn undo(
        &self,
        system: &mut impl System,
        env: &EnvFile,
        added: &[Publication],
        previous: Option<String>,
        port: u16,
    ) {
        let mut failures = Vec::new();
        if let Err(error) = write_atomic(&env.path, &env.content, env.mode) {
            failures.push(error.to_string());
        }
        let state = match previous {
            Some(previous) => write_atomic(&self.state_file, &previous, 0o600),
            None => fs::remove_file(&self.state_file).map_err(Into::into),
        };
        if let Err(error) = state {
            failures.push(error.to_string());
        }
        turn_off(system, added);
        if let Err(error) = restart_and_check(system, &self.unit, port).await {
            failures.push(error.to_string());
        }
        for failure in &failures {
            eprintln!("rollback: {failure}");
        }
        if failures.is_empty() {
            eprintln!("changes undone");
        }
    }

    /// # Errors
    /// If there is nothing to revert, or `tailscale serve` could not be turned off: `.env` is
    /// restored all the same, and the state is kept to try again.
    pub async fn revert(&self, system: &mut impl System, dry: bool) -> Result<()> {
        let state = read_state(&self.state_file)?
            .ok_or_else(|| format!("nothing to revert: no {}", self.state_file.display()))?;
        let env = EnvFile::read(&self.env_file)?;
        let targets = env.publications()?;
        let port = targets[0].port;
        let content = state
            .lines
            .iter()
            .fold(env.content.clone(), |content, (key, lines)| {
                replace_key(&content, key, lines)
            });
        let mine = [state.serve_added, state.preview_serve_added];
        let ours: Vec<&Publication> = targets
            .iter()
            .zip(mine)
            .filter(|(_, m)| *m)
            .map(|(p, _)| p)
            .collect();
        // With tailscale down `.env` is restored all the same.
        let mut off = Vec::new();
        let mut unreachable = None;
        if !ours.is_empty() {
            let mut look = || -> Result<()> {
                let host = tailnet_host(system)?;
                for publication in &ours {
                    if serve_state(system, &host, publication)?.0 == Use::Ours {
                        off.push((*publication).clone());
                    }
                }
                Ok(())
            };
            unreachable = look().err();
        }
        if dry {
            println!("dry-run: nothing changes. It would:");
            for publication in &off {
                println!("- tailscale {}", publication.off().join(" "));
            }
            if let Some(error) = unreachable {
                println!("- (tailscale serve cannot be asked now: {error})");
            }
            println!(
                "- restore {:?} in {}",
                state.lines.keys(),
                env.path.display()
            );
            println!("- restart {}", self.unit);
            return Ok(());
        }
        for publication in &off {
            if let Err(error) = run(system, "tailscale", &publication.off()) {
                unreachable = Some(error);
            }
        }
        write_atomic(&env.path, &content, env.mode)?;
        restart_and_check(system, &self.unit, port).await?;
        if let Some(error) = unreachable {
            return Err(format!(
                "{error}\n.env is restored, but tailscale serve may still be on: run --revert again with tailscale connected"
            )
            .into());
        }
        fs::remove_file(&self.state_file)?;
        println!("reverted");
        Ok(())
    }
}

fn turn_off(system: &mut impl System, added: &[Publication]) {
    for publication in added {
        if let Err(error) = run(system, "tailscale", &publication.off()) {
            eprintln!("could not turn port {} off: {error}", publication.https);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{super::fake::Fake, *};

    const ENV: &str = "A=1\r\nPRDM_PUBLIC_URL=http://localhost:4601\r\nB=$x";

    fn setup() -> (PathBuf, Exposure, Fake) {
        let directory = std::env::temp_dir().join(format!("prdm-tailnet-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let exposure = Exposure {
            env_file: directory.join(".env"),
            state_file: directory.join("state.json"),
            unit: "u.service".into(),
        };
        fs::write(&exposure.env_file, ENV).unwrap();
        let mut fake = Fake::default();
        fake.says(
            "tailscale status --json",
            r#"{"BackendState":"Running","Self":{"DNSName":"box.ts.net."},"CertDomains":["box.ts.net"]}"#,
        );
        (directory, exposure, fake)
    }

    #[tokio::test]
    async fn exposing_and_reverting_leaves_the_env_file_as_it_was() {
        let (directory, exposure, mut fake) = setup();
        exposure.expose(&mut fake, false).await.unwrap();
        let exposed = fs::read_to_string(&exposure.env_file).unwrap();
        assert!(
            exposed.starts_with("A=1\r\nPRDM_PUBLIC_URL=https://box.ts.net\r\nB=$x\r\n"),
            "{exposed}"
        );
        assert!(exposed.contains("PRDM_TRUST_PROXY=1\r\n"), "{exposed}");
        assert!(fake
            .calls
            .contains(&"tailscale serve --bg --https=443 http://127.0.0.1:4601".to_owned()));

        exposure.revert(&mut fake, false).await.unwrap();
        let reverted = fs::read_to_string(&exposure.env_file).unwrap();
        assert_eq!(reverted, format!("{ENV}\r\n"));
        assert!(!exposure.state_file.exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn a_failed_verification_undoes_the_changes() {
        let (directory, exposure, mut fake) = setup();
        fake.down.push("https://".into());
        exposure.expose(&mut fake, false).await.unwrap_err();
        assert_eq!(fs::read_to_string(&exposure.env_file).unwrap(), ENV);
        assert!(!exposure.state_file.exists());
        assert!(fake
            .calls
            .contains(&"tailscale serve --https=443 off".to_owned()));
        fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn a_funnel_or_a_port_in_use_stops_before_any_change() {
        let (directory, exposure, mut fake) = setup();
        fake.says(
            "tailscale serve status --json",
            r#"{"AllowFunnel":{"box.ts.net:443":true}}"#,
        );
        let error = exposure.expose(&mut fake, false).await.unwrap_err();
        assert!(error.to_string().contains("funnel"), "{error}");
        fake.says(
            "tailscale serve status --json",
            r#"{"TCP":{"443":{"HTTPS":true}}}"#,
        );
        exposure.expose(&mut fake, false).await.unwrap_err();
        assert_eq!(fs::read_to_string(&exposure.env_file).unwrap(), ENV);
        assert!(!fake.calls.iter().any(|call| call.contains("--bg")));
        fs::remove_dir_all(directory).unwrap();
    }
}
