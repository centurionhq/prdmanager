//! Port of `render/service.ts`: the same bubblewrap and systemd wrappers, limits and closed protocol.

use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

const BWRAP: &str = "/usr/bin/bwrap";
const SYSTEMD_RUN: &str = "/usr/bin/systemd-run";
const PRLIMIT: &str = "/usr/bin/prlimit";
const MAX_OUTPUT_BYTES: u64 = 20 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MEMORY_MB: u32 = 1024;
pub const TIMEOUT: Duration = Duration::from_secs(45);
pub const VIDEO_TIMEOUT: Duration = Duration::from_secs(240);
const NO_SCRIPTS: &str = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">"#;

static NEXT: AtomicU64 = AtomicU64::new(0);

pub struct Renderer {
    pub browser: PathBuf,
    pub ffmpeg: PathBuf,
    /// Measurement only: the highest `memory.peak` seen of any drawing's cgroup.
    pub peak: AtomicU64,
}

struct Work(PathBuf);

impl Drop for Work {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn cgroup_peak(unit: &str) -> Option<u64> {
    let uid = rustix::process::getuid().as_raw();
    let path = format!("/sys/fs/cgroup/user.slice/user-{uid}.slice/user@{uid}.service/app.slice/{unit}.scope/memory.peak");
    std::fs::read_to_string(path).ok()?.trim().parse().ok()
}

impl Renderer {
    fn run(&self, unit: &str, command: &[String], timeout: Duration) -> Result<i32, String> {
        let keep = ["XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
        let mut child = Command::new(&command[0])
            .args(&command[1..])
            .env_clear()
            .envs(std::env::vars().filter(|(name, _)| keep.contains(&name.as_str())))
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let started = Instant::now();
        loop {
            if let Some(peak) = cgroup_peak(unit) {
                self.peak.fetch_max(peak, Ordering::Relaxed);
            }
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                return Ok(status.code().unwrap_or(-1));
            }
            if started.elapsed() > timeout {
                if let Some(group) = rustix::process::Pid::from_raw(child.id().cast_signed()) {
                    let _ =
                        rustix::process::kill_process_group(group, rustix::process::Signal::KILL);
                }
                let _ = child.wait();
                return Err("timeout".into());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// One input file in, one file of a fixed name out.
    ///
    /// # Errors
    /// `timeout`, `exit_<code>`, or an output that is missing, a link, empty or too large.
    pub fn sandbox(
        &self,
        input: &str,
        output: &str,
        read_only: &[&Path],
        timeout: Duration,
        command: &[String],
    ) -> Result<Vec<u8>, String> {
        let number = NEXT.fetch_add(1, Ordering::Relaxed);
        let work = Work(
            std::env::temp_dir().join(format!("prdm-render-proof-{}-{number}", std::process::id())),
        );
        let (in_dir, out_dir) = (work.0.join("in"), work.0.join("out"));
        std::fs::create_dir_all(&in_dir)
            .and_then(|()| std::fs::create_dir_all(&out_dir))
            .map_err(|e| e.to_string())?;
        std::fs::write(in_dir.join("page.html"), input).map_err(|e| e.to_string())?;
        let unit = format!("prdm-proof-{}-{number}", std::process::id());
        let text = |p: &Path| p.to_string_lossy().into_owned();
        let browser_dir = text(self.browser.parent().ok_or("no browser")?);
        let mut full: Vec<String> = [SYSTEMD_RUN, "--user", "--scope", "--quiet", "--collect"]
            .map(String::from)
            .into();
        full.push(format!("--unit={unit}"));
        full.extend(["-p".into(), format!("MemoryMax={MEMORY_MB}M")]);
        full.extend(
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
        full.extend(["--ro-bind".into(), browser_dir.clone(), browser_dir]);
        for path in read_only {
            full.extend(["--ro-bind".into(), text(path), text(path)]);
        }
        full.extend([
            "--ro-bind".into(),
            text(&in_dir),
            "/in".into(),
            "--bind".into(),
            text(&out_dir),
            "/out".into(),
        ]);
        full.extend(["--clearenv", "--setenv", "HOME", "/tmp", "--", PRLIMIT].map(String::from));
        full.extend([
            format!("--fsize={MAX_FILE_BYTES}"),
            "--core=0".into(),
            "--".into(),
        ]);
        full.extend_from_slice(command);
        match self.run(&unit, &full, timeout)? {
            0 => read_output(&out_dir.join(output)),
            code => Err(format!("exit_{code}")),
        }
    }

    fn browse(&self, html: &str, output: &str, flags: &[String]) -> Result<Vec<u8>, String> {
        let mut command = vec![self.browser.to_string_lossy().into_owned()];
        command.extend(
            [
                "--headless",
                "--disable-gpu",
                "--disable-dev-shm-usage",
                "--user-data-dir=/tmp/profile",
            ]
            .map(String::from),
        );
        command.extend_from_slice(flags);
        command.push("file:///in/page.html".into());
        self.sandbox(html, output, &[], TIMEOUT, &command)
    }

    /// # Errors
    /// See [`Renderer::sandbox`].
    pub fn png(&self, html: &str, width: u32, height: u32) -> Result<Vec<u8>, String> {
        let flags = [
            "--hide-scrollbars".into(),
            "--force-device-scale-factor=1".into(),
            format!("--window-size={width},{height}"),
            "--screenshot=/out/screen.png".into(),
        ];
        let image = self.browse(html, "screen.png", &flags)?;
        image
            .starts_with(b"\x89PNG\r\n\x1a\n")
            .then_some(image)
            .ok_or_else(|| "failed".into())
    }

    /// # Errors
    /// See [`Renderer::sandbox`].
    pub fn pdf(&self, html: &str) -> Result<Vec<u8>, String> {
        let file = self.browse(
            html,
            "page.pdf",
            &[
                "--no-pdf-header-footer".into(),
                "--print-to-pdf=/out/page.pdf".into(),
            ],
        )?;
        file.starts_with(b"%PDF-")
            .then_some(file)
            .ok_or_else(|| "failed".into())
    }

    /// # Errors
    /// See [`Renderer::sandbox`].
    pub fn dom(&self, html: &str, width: u32, height: u32) -> Result<String, String> {
        let mut command: Vec<String> =
            ["/bin/sh", "-c", "\"$0\" \"$@\" >/out/dom.html 2>/dev/null"]
                .map(String::from)
                .into();
        command.push(self.browser.to_string_lossy().into_owned());
        command.extend(
            [
                "--headless",
                "--disable-gpu",
                "--disable-dev-shm-usage",
                "--user-data-dir=/tmp/profile",
                "--hide-scrollbars",
            ]
            .map(String::from),
        );
        command.extend([
            format!("--window-size={width},{height}"),
            "--dump-dom".into(),
            "file:///in/page.html".into(),
        ]);
        String::from_utf8(self.sandbox(html, "dom.html", &[], TIMEOUT, &command)?)
            .map_err(|e| e.to_string())
    }

    /// The driver is this very binary, run inside the sandbox: no interpreter goes in.
    ///
    /// # Errors
    /// `too_long`, `no_animation`, or see [`Renderer::sandbox`].
    pub fn video(&self, html: &str) -> Result<Vec<u8>, String> {
        let me = std::env::current_exe().map_err(|e| e.to_string())?;
        let body = html.strip_prefix("<!DOCTYPE html>").unwrap_or(html);
        let page = format!("<!DOCTYPE html>{NO_SCRIPTS}{body}");
        let command = [&me, Path::new("video-driver"), &self.browser, &self.ffmpeg]
            .map(|p| p.to_string_lossy().into_owned());
        let video = self
            .sandbox(
                &page,
                "video.webm",
                &[&me, &self.ffmpeg],
                VIDEO_TIMEOUT,
                &command,
            )
            .map_err(|e| match e.as_str() {
                "exit_3" => "too_long".into(),
                "exit_4" => "no_animation".into(),
                _ => e,
            })?;
        video
            .starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
            .then_some(video)
            .ok_or_else(|| "failed".into())
    }
}

/// Never follows a link the sandbox may have left there, and never reads more than the cap.
///
/// # Errors
/// `failed` or `output_too_large`.
pub fn read_output(path: &Path) -> Result<Vec<u8>, String> {
    let flags = rustix::fs::OFlags::NOFOLLOW | rustix::fs::OFlags::NONBLOCK;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(flags.bits().cast_signed())
        .open(path)
        .map_err(|_| "failed")?;
    let stat = file.metadata().map_err(|_| "failed")?;
    if !stat.is_file() || stat.len() == 0 {
        return Err("failed".into());
    }
    if stat.len() > MAX_OUTPUT_BYTES {
        return Err("output_too_large".into());
    }
    let mut content = Vec::new();
    file.take(MAX_OUTPUT_BYTES)
        .read_to_end(&mut content)
        .map_err(|_| "failed")?;
    Ok(content)
}
