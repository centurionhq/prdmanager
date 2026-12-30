//! Port of `render/service.ts`, the isolated renderer. What it draws is hostile, so the browser only ever runs
//! inside bubblewrap (no network, no files of the machine but the system libraries, the browser and one input
//! and one output directory) and inside a systemd scope that caps its memory, with a deadline that kills it.
//! If any of that cannot be set up, the renderer is unavailable: nothing is ever drawn outside the sandbox.
//!
//! The protocol is closed: files go in, one file of a fixed name comes out. Nothing the sandboxed process says
//! is read, and the output is not followed if it is a link.

mod sandbox;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use sandbox::Job;

const PDFTOTEXT: &str = "/usr/bin/pdftotext";
const MAX_SIDE: u32 = 10_000;
const MAX_PDF_CHARS: usize = 500_000;
const TIMEOUT: Duration = Duration::from_secs(45);
const PDF_TEXT_TIMEOUT: Duration = Duration::from_secs(15);
/// Thirty seconds of frames take far longer than one picture.
const VIDEO_TIMEOUT: Duration = Duration::from_secs(240);
/// How long a failed probe is believed before trying again.
const PROBE_RETRY: Duration = Duration::from_secs(60);
/// The design has no script after sanitizing; this keeps it so while the page is being driven.
const NO_SCRIPTS: &str = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenderError {
    IsolationUnavailable,
    InvalidRequest,
    TooLong,
    NoAnimation,
    Timeout,
    Cancelled,
    Failed,
    OutputTooLarge,
}

impl RenderError {
    #[must_use]
    pub fn code(self) -> &'static str {
        match self {
            Self::IsolationUnavailable => "isolation_unavailable",
            Self::InvalidRequest => "invalid_request",
            Self::TooLong => "too_long",
            Self::NoAnimation => "no_animation",
            Self::Timeout => "timeout",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
            Self::OutputTooLarge => "output_too_large",
        }
    }
}

impl std::fmt::Display for RenderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "render: {}", self.code())
    }
}

impl std::error::Error for RenderError {}

/// Stops a drawing from another thread. Clones share the order.
#[derive(Debug, Clone, Default)]
pub struct Cancel {
    cancelled: Arc<AtomicBool>,
    deadline: Option<Instant>,
}

impl Cancel {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
    }

    /// The same order, which also gives itself at `deadline`.
    #[must_use]
    pub fn until(&self, deadline: Instant) -> Self {
        Self {
            cancelled: Arc::clone(&self.cancelled),
            deadline: Some(deadline),
        }
    }

    #[must_use]
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed) || self.deadline.is_some_and(|d| Instant::now() >= d)
    }
}

/// What the exports ask of a renderer. [`Renderer`] is the one there is; the trait lets the parity tests see
/// the pages that would be drawn.
pub trait Draw {
    /// The page as a PNG of that size.
    ///
    /// # Errors
    /// [`RenderError`].
    fn png(
        &self,
        html: &str,
        width: u32,
        height: u32,
        cancel: &Cancel,
    ) -> Result<Vec<u8>, RenderError>;
    /// The page's own tree once it has loaded, as the browser has it.
    ///
    /// # Errors
    /// [`RenderError`].
    fn dom(
        &self,
        html: &str,
        width: u32,
        height: u32,
        cancel: &Cancel,
    ) -> Result<String, RenderError>;
    /// The page printed, on the paper its own `@page` asks for.
    ///
    /// # Errors
    /// [`RenderError`].
    fn pdf(&self, html: &str, cancel: &Cancel) -> Result<Vec<u8>, RenderError>;
    /// The animations of the page, from start to end, as `WebM` at 1280×720.
    ///
    /// # Errors
    /// [`RenderError`].
    fn video(&self, html: &str, cancel: &Cancel) -> Result<Vec<u8>, RenderError>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PdfText {
    pub text: String,
    pub truncated: bool,
}

/// The programs a [`Renderer`] runs.
#[derive(Debug, Clone, Default)]
pub struct Programs {
    /// `chrome-headless-shell`: the full browser never exits after a screenshot.
    pub browser: Option<PathBuf>,
    /// The encoder Playwright installs: VP8 and `WebM`, which is all that is made here.
    pub ffmpeg: Option<PathBuf>,
    /// The `prdm-video-driver` binary of this crate, which runs inside the sandbox.
    pub video_driver: Option<PathBuf>,
}

/// The newest `<prefix>-<revision>/<file>` under `browsers`.
fn newest(browsers: &Path, prefix: &str, file: &str) -> Option<PathBuf> {
    std::fs::read_dir(browsers)
        .ok()?
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().into_string().ok()?;
            let revision: u32 = name.strip_prefix(prefix)?.strip_prefix('-')?.parse().ok()?;
            Some((revision, browsers.join(name).join(file)))
        })
        .filter(|(_, path)| path.exists())
        .max()
        .map(|(_, path)| path)
}

impl Programs {
    /// What Playwright installed under `browsers` (usually `~/.cache/ms-playwright`).
    #[must_use]
    pub fn installed(browsers: &Path, video_driver: Option<PathBuf>) -> Self {
        Self {
            browser: newest(
                browsers,
                "chromium_headless_shell",
                "chrome-headless-shell-linux64/chrome-headless-shell",
            ),
            ffmpeg: newest(browsers, "ffmpeg", "ffmpeg-linux"),
            video_driver,
        }
    }
}

/// One drawing at a time, and one recording: recordings take minutes and would hold everyone else back.
#[derive(Debug, Default)]
pub struct Renderer {
    programs: Programs,
    drawing: Mutex<()>,
    recording: Mutex<()>,
    probe: Mutex<Option<(Instant, bool)>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The turn, unless the order to stop came while waiting for it.
fn turn<'a>(line: &'a Mutex<()>, cancel: &Cancel) -> Result<MutexGuard<'a, ()>, RenderError> {
    let turn = lock(line);
    if cancel.is_cancelled() {
        return Err(RenderError::Cancelled);
    }
    Ok(turn)
}

fn is_side(side: u32) -> bool {
    (1..=MAX_SIDE).contains(&side)
}

fn starts_with(content: Vec<u8>, magic: &[u8]) -> Result<Vec<u8>, RenderError> {
    if content.starts_with(magic) {
        Ok(content)
    } else {
        Err(RenderError::Failed)
    }
}

/// The page with a policy that lets no script run, right after its doctype.
fn without_scripts(html: &str) -> String {
    const DOCTYPE: &str = "<!doctype html>";
    let trimmed = html.trim_start();
    let has = trimmed
        .get(..DOCTYPE.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(DOCTYPE));
    let at = if has {
        html.len() - trimmed.len() + DOCTYPE.len()
    } else {
        0
    };
    let doctype = if has { &html[..at] } else { "<!DOCTYPE html>" };
    format!("{doctype}{NO_SCRIPTS}{}", &html[at..])
}

impl Renderer {
    #[must_use]
    pub fn new(programs: Programs) -> Self {
        Self {
            programs,
            ..Self::default()
        }
    }

    /// A renderer that draws nothing, as on a machine that cannot isolate.
    #[must_use]
    pub fn unavailable() -> Self {
        Self::default()
    }

    fn browser(&self) -> Result<&Path, RenderError> {
        self.programs
            .browser
            .as_deref()
            .filter(|browser| sandbox::is_equipped() && browser.exists())
            .ok_or(RenderError::IsolationUnavailable)
    }

    /// Whether this machine can draw in isolation. Only a drawing that came out proves it.
    pub fn available(&self) -> bool {
        if self.browser().is_err() {
            return false;
        }
        let mut probe = lock(&self.probe);
        if let Some((at, ok)) = *probe {
            if ok || at.elapsed() < PROBE_RETRY {
                return ok;
            }
        }
        let ok = {
            let _turn = lock(&self.drawing);
            self.screenshot("<p>ok</p>", 64, 64, &Cancel::new()).is_ok()
        };
        *probe = Some((Instant::now(), ok));
        ok
    }

    /// Whether this machine can record an animated page: isolation, the encoder and the driver.
    pub fn can_record(&self) -> bool {
        self.recorder().is_ok()
    }

    fn recorder(&self) -> Result<(&Path, &Path), RenderError> {
        let there = |path: &Option<PathBuf>| path.clone().is_some_and(|p| p.exists());
        match (&self.programs.ffmpeg, &self.programs.video_driver) {
            (Some(ffmpeg), Some(driver))
                if there(&self.programs.ffmpeg)
                    && there(&self.programs.video_driver)
                    && self.available() =>
            {
                Ok((ffmpeg, driver))
            }
            _ => Err(RenderError::IsolationUnavailable),
        }
    }

    /// The browser over one page: `flags` say what comes out, in `/out/<output>`.
    fn browse(
        &self,
        html: &str,
        output: &str,
        shell: bool,
        flags: &[String],
        cancel: &Cancel,
    ) -> Result<Vec<u8>, RenderError> {
        let browser = self.browser()?;
        let mut command: Vec<String> = Vec::new();
        if shell {
            // The browser writes the tree to its standard output, which the shell keeps inside.
            let script = format!("\"$0\" \"$@\" >/out/{output} 2>/dev/null");
            command.extend(["/bin/sh".into(), "-c".into(), script]);
        }
        command.push(browser.to_string_lossy().into_owned());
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
        sandbox::run(
            &Job {
                input_name: "page.html",
                input: html.as_bytes(),
                output_name: output,
                browser: Some(browser),
                read_only: &[],
                command: &command,
                timeout: TIMEOUT,
                may_be_empty: false,
            },
            cancel,
        )
        .map_err(sandbox::Failure::into_error)
    }

    fn screenshot(
        &self,
        html: &str,
        width: u32,
        height: u32,
        cancel: &Cancel,
    ) -> Result<Vec<u8>, RenderError> {
        let flags = [
            "--hide-scrollbars".into(),
            "--force-device-scale-factor=1".into(),
            format!("--window-size={width},{height}"),
            "--screenshot=/out/screen.png".into(),
        ];
        let image = self.browse(html, "screen.png", false, &flags, cancel)?;
        starts_with(image, b"\x89PNG\r\n\x1a\n")
    }

    /// Whether this machine can take the text out of a PDF in isolation. Making a file proves the sandbox
    /// starts.
    pub fn can_read_pdf(&self) -> bool {
        sandbox::is_equipped()
            && Path::new(PDFTOTEXT).exists()
            && sandbox::run(
                &Job {
                    input_name: "none",
                    input: b"",
                    output_name: "ok",
                    browser: None,
                    read_only: &[],
                    command: &["/usr/bin/touch".into(), "/out/ok".into()],
                    timeout: PDF_TEXT_TIMEOUT,
                    may_be_empty: true,
                },
                &Cancel::new(),
            )
            .is_ok()
    }

    /// The text of a PDF. Poppler parses a hostile file, so only ever inside the sandbox.
    ///
    /// # Errors
    /// [`RenderError`].
    pub fn pdf_text(&self, pdf: &[u8], cancel: &Cancel) -> Result<PdfText, RenderError> {
        if !self.can_read_pdf() {
            return Err(RenderError::IsolationUnavailable);
        }
        let _turn = turn(&self.drawing, cancel)?;
        let command = [
            PDFTOTEXT,
            "-q",
            "-enc",
            "UTF-8",
            "-l",
            "200",
            "/in/file.pdf",
            "/out/text.txt",
        ]
        .map(String::from);
        let output = sandbox::run(
            &Job {
                input_name: "file.pdf",
                input: pdf,
                output_name: "text.txt",
                browser: None,
                read_only: &[],
                command: &command,
                timeout: PDF_TEXT_TIMEOUT,
                may_be_empty: true,
            },
            cancel,
        )
        .map_err(sandbox::Failure::into_error)?;
        let text = String::from_utf8_lossy(&output);
        let kept: String = text.chars().take(MAX_PDF_CHARS).collect();
        let truncated = kept.len() < text.len();
        Ok(PdfText {
            text: kept,
            truncated,
        })
    }

    fn drawing_turn(&self, cancel: &Cancel) -> Result<MutexGuard<'_, ()>, RenderError> {
        if !self.available() {
            return Err(RenderError::IsolationUnavailable);
        }
        turn(&self.drawing, cancel)
    }
}

impl Draw for Renderer {
    fn png(
        &self,
        html: &str,
        width: u32,
        height: u32,
        cancel: &Cancel,
    ) -> Result<Vec<u8>, RenderError> {
        if !is_side(width) || !is_side(height) {
            return Err(RenderError::InvalidRequest);
        }
        let _turn = self.drawing_turn(cancel)?;
        self.screenshot(html, width, height, cancel)
    }

    fn dom(
        &self,
        html: &str,
        width: u32,
        height: u32,
        cancel: &Cancel,
    ) -> Result<String, RenderError> {
        if !is_side(width) || !is_side(height) {
            return Err(RenderError::InvalidRequest);
        }
        let _turn = self.drawing_turn(cancel)?;
        let flags = [
            "--hide-scrollbars".into(),
            format!("--window-size={width},{height}"),
            "--dump-dom".into(),
        ];
        let tree = self.browse(html, "dom.html", true, &flags, cancel)?;
        Ok(String::from_utf8_lossy(&tree).into_owned())
    }

    fn pdf(&self, html: &str, cancel: &Cancel) -> Result<Vec<u8>, RenderError> {
        let _turn = self.drawing_turn(cancel)?;
        let flags = [
            "--no-pdf-header-footer".into(),
            "--print-to-pdf=/out/page.pdf".into(),
        ];
        let file = self.browse(html, "page.pdf", false, &flags, cancel)?;
        starts_with(file, b"%PDF-")
    }

    fn video(&self, html: &str, cancel: &Cancel) -> Result<Vec<u8>, RenderError> {
        let (ffmpeg, driver) = self.recorder()?;
        let browser = self.browser()?;
        let _turn = turn(&self.recording, cancel)?;
        let command = [driver, browser, ffmpeg].map(|p| p.to_string_lossy().into_owned());
        let video = sandbox::run(
            &Job {
                input_name: "page.html",
                input: without_scripts(html).as_bytes(),
                output_name: "video.webm",
                browser: Some(browser),
                read_only: &[driver, ffmpeg],
                command: &command,
                timeout: VIDEO_TIMEOUT,
                may_be_empty: false,
            },
            cancel,
        )
        .map_err(|failure| match failure {
            sandbox::Failure::Exit(3) => RenderError::TooLong,
            sandbox::Failure::Exit(4) => RenderError::NoAnimation,
            other => other.into_error(),
        })?;
        starts_with(video, &[0x1a, 0x45, 0xdf, 0xa3])
    }
}
