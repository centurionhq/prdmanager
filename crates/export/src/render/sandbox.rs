//! The wrappers and their limits: the same command line as `sandboxCommand` in `render/service.ts`.

use std::fs::Permissions;
use std::io::Read;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use super::{Cancel, RenderError};

const BWRAP: &str = "/usr/bin/bwrap";
const SYSTEMD_RUN: &str = "/usr/bin/systemd-run";
const PRLIMIT: &str = "/usr/bin/prlimit";
const MAX_OUTPUT_BYTES: u64 = 20 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MEMORY_MB: u32 = 1024;

/// One input file in, one file of a fixed name out.
pub struct Job<'a> {
    pub input_name: &'a str,
    pub input: &'a [u8],
    pub output_name: &'a str,
    /// Its directory is bound, read only.
    pub browser: Option<&'a Path>,
    /// Read only, besides the system and the browser.
    pub read_only: &'a [&'a Path],
    /// With `/in` and `/out` as the sandbox sees them.
    pub command: &'a [String],
    pub timeout: Duration,
    /// An empty output is an answer, not a failure.
    pub may_be_empty: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    /// The command ended with this code; some codes say why.
    Exit(i32),
    Error(RenderError),
}

impl Failure {
    pub fn into_error(self) -> RenderError {
        match self {
            Self::Exit(_) => RenderError::Failed,
            Self::Error(error) => error,
        }
    }
}

impl From<RenderError> for Failure {
    fn from(error: RenderError) -> Self {
        Self::Error(error)
    }
}

pub fn is_equipped() -> bool {
    [BWRAP, SYSTEMD_RUN, PRLIMIT]
        .iter()
        .all(|program| Path::new(program).exists())
}

fn command_line(job: &Job, unit: &str, in_dir: &Path, out_dir: &Path) -> Vec<String> {
    let text = |path: &Path| path.to_string_lossy().into_owned();
    let bind = |from: String, to: String| ["--ro-bind".to_owned(), from, to];
    let mut line: Vec<String> = [SYSTEMD_RUN, "--user", "--scope", "--quiet", "--collect"]
        .map(String::from)
        .into();
    line.push(format!("--unit={unit}"));
    line.extend(["-p".into(), format!("MemoryMax={MEMORY_MB}M")]);
    line.extend(
        [
            "-p",
            "MemorySwapMax=0",
            "-p",
            "TasksMax=512",
            "--",
            BWRAP,
            "--unshare-all",
            "--die-with-parent",
            "--new-session",
            "--ro-bind",
            "/usr",
            "/usr",
            "--symlink",
            "usr/lib",
            "/lib",
            "--symlink",
            "usr/lib64",
            "/lib64",
            "--symlink",
            "usr/bin",
            "/bin",
            "--ro-bind-try",
            "/etc/fonts",
            "/etc/fonts",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--tmpfs",
            "/tmp",
        ]
        .map(String::from),
    );
    let browser = job.browser.and_then(Path::parent);
    for path in browser.into_iter().chain(job.read_only.iter().copied()) {
        line.extend(bind(text(path), text(path)));
    }
    line.extend(bind(text(in_dir), "/in".into()));
    line.extend(["--bind".into(), text(out_dir), "/out".into()]);
    line.extend(["--clearenv", "--setenv", "HOME", "/tmp", "--", PRLIMIT].map(String::from));
    line.extend([
        format!("--fsize={MAX_FILE_BYTES}"),
        "--core=0".into(),
        "--".into(),
    ]);
    line.extend_from_slice(job.command);
    line
}

/// In its own process group, so the deadline takes all of it; the server's environment does not go with it.
fn spawn_and_wait(line: &[String], timeout: Duration, cancel: &Cancel) -> Result<(), Failure> {
    let keep = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
    let mut child = Command::new(&line[0])
        .args(&line[1..])
        .env_clear()
        .envs(keep.iter().filter_map(|k| Some((k, std::env::var_os(k)?))))
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| RenderError::Failed)?;
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|_| RenderError::Failed)? {
            return match status.code() {
                Some(0) => Ok(()),
                code => Err(Failure::Exit(code.unwrap_or(-1))),
            };
        }
        let stopped = if cancel.is_cancelled() {
            Some(RenderError::Cancelled)
        } else {
            (started.elapsed() > timeout).then_some(RenderError::Timeout)
        };
        if let Some(why) = stopped {
            if let Some(group) = i32::try_from(child.id())
                .ok()
                .and_then(rustix::process::Pid::from_raw)
            {
                // It may be gone already.
                let _ = rustix::process::kill_process_group(group, rustix::process::Signal::KILL);
            }
            let _ = child.wait();
            return Err(why.into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Never follows a link the sandbox may have left there, and never reads more than the cap.
fn read_output(path: &Path, may_be_empty: bool) -> Result<Vec<u8>, RenderError> {
    let flags = rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(i32::try_from(flags.bits()).unwrap_or_default())
        .open(path)
        .map_err(|_| RenderError::Failed)?;
    let stat = file.metadata().map_err(|_| RenderError::Failed)?;
    if !stat.is_file() || (stat.len() == 0 && !may_be_empty) {
        return Err(RenderError::Failed);
    }
    if stat.len() > MAX_OUTPUT_BYTES {
        return Err(RenderError::OutputTooLarge);
    }
    let mut content = Vec::new();
    file.take(MAX_OUTPUT_BYTES)
        .read_to_end(&mut content)
        .map_err(|_| RenderError::Failed)?;
    Ok(content)
}

/// Runs the job in a directory of its own, which goes away with it.
pub fn run(job: &Job, cancel: &Cancel) -> Result<Vec<u8>, Failure> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let failed = |_: std::io::Error| RenderError::Failed;
    let work = tempfile::Builder::new()
        .prefix("prdm-render-")
        .permissions(Permissions::from_mode(0o700))
        .tempdir()
        .map_err(failed)?;
    let (in_dir, out_dir) = (work.path().join("in"), work.path().join("out"));
    std::fs::create_dir(&in_dir).map_err(failed)?;
    std::fs::create_dir(&out_dir).map_err(failed)?;
    std::fs::write(in_dir.join(job.input_name), job.input).map_err(failed)?;
    let unit = format!(
        "prdm-render-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    let line = command_line(job, &unit, &in_dir, &out_dir);
    spawn_and_wait(&line, job.timeout, cancel)?;
    Ok(read_output(
        &out_dir.join(job.output_name),
        job.may_be_empty,
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str, timeout: u64, cancel: &Cancel) -> Result<Vec<u8>, Failure> {
        let command = ["/bin/sh", "-c", script].map(String::from);
        run(
            &Job {
                input_name: "x",
                input: b"x",
                output_name: "o",
                browser: None,
                read_only: &[],
                command: &command,
                timeout: Duration::from_secs(timeout),
                may_be_empty: false,
            },
            cancel,
        )
    }

    /// The limits, on a machine that can isolate (it needs a systemd user session; CI may have none).
    #[test]
    fn the_sandbox_holds_its_limits() {
        let cancel = Cancel::new();
        if !is_equipped() || shell("echo k >/out/o", 20, &cancel).is_err() {
            eprintln!("SKIPPED: this machine cannot set up the sandbox");
            return;
        }
        let error = |result: Result<Vec<u8>, Failure>| result.expect_err("refused").into_error();
        assert_eq!(
            error(shell("sleep 60 & sleep 60", 1, &cancel)),
            RenderError::Timeout
        );
        assert_eq!(
            error(shell("head -c 21M /dev/zero >/out/o", 20, &Cancel::new())),
            RenderError::OutputTooLarge
        );
        assert_eq!(
            error(shell("ln -s /etc/hostname /out/o", 20, &cancel)),
            RenderError::Failed
        );
        // Neither the home directory nor any interface but the loopback is there.
        let hidden = "test ! -e /home && test \"$(grep -c : /proc/net/dev)\" = 1 && echo k >/out/o";
        assert!(shell(hidden, 20, &cancel).is_ok());
        let stop = Cancel::new().until(Instant::now() + Duration::from_millis(300));
        assert_eq!(error(shell("sleep 60", 20, &stop)), RenderError::Cancelled);
    }
}
