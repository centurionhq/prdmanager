//! Port of `render/video-driver.ts`. Runs *inside* the sandbox: it drives the headless shell over its
//! debugging pipe (descriptors 3 and 4, handed over by `sh`, so no `unsafe` is needed) and feeds ffmpeg.
//! The page is hostile; this program is ours, and only the video leaves. Exit codes: 0, a video; 3, longer
//! than the maximum; 4, nothing moves; 1, anything else.
//!
//! `prdm-video-driver <chrome-headless-shell> <ffmpeg>`

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

const WIDTH: u32 = 1280;
const HEIGHT: u32 = 720;
const FPS: f64 = 30.0;
const MAX_SECONDS: f64 = 30.0;

const SEEK: &str = "(at) => {
  for (const one of document.getAnimations()) { one.pause(); one.currentTime = at; }
  for (const svg of document.querySelectorAll('svg')) { svg.pauseAnimations(); svg.setCurrentTime(at / 1000); }
}";

const LENGTH: &str = r"(() => {
  const seconds = (value) => {
    const found = /^\s*(\d+(?:\.\d+)?)(ms|s|min)?\s*$/.exec(value || '');
    return found ? Number(found[1]) * (found[2] === 'ms' ? 0.001 : found[2] === 'min' ? 60 : 1) : 0;
  };
  let length = 0;
  for (const one of document.getAnimations()) {
    const { delay, duration, iterations } = one.effect.getComputedTiming();
    length = Math.max(length, (delay || 0) + (Number(duration) || 0) * (iterations === Infinity ? 1 : iterations));
  }
  for (const at of document.querySelectorAll('animate, animateTransform, animateMotion, set')) {
    const times = Math.max(1, Number(at.getAttribute('repeatCount')) || 1);
    length = Math.max(length, (seconds(at.getAttribute('begin')) + seconds(at.getAttribute('dur')) * times) * 1000);
  }
  return length;
})()";

struct Browser {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    last: u64,
    session: Option<String>,
}

impl Browser {
    fn call(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        self.last += 1;
        let mut message = json!({"id": self.last, "method": method, "params": params});
        if let Some(session) = &self.session {
            message["sessionId"] = session.as_str().into();
        }
        let mut bytes = message.to_string().into_bytes();
        bytes.push(0);
        self.input.write_all(&bytes).map_err(|e| e.to_string())?;
        loop {
            let mut received = Vec::new();
            if self
                .output
                .read_until(0, &mut received)
                .map_err(|e| e.to_string())?
                == 0
            {
                return Err("the browser left".into());
            }
            received.pop();
            let mut answer: Value = serde_json::from_slice(&received).map_err(|e| e.to_string())?;
            if answer["id"].as_u64() == Some(self.last) {
                return if answer["error"].is_null() {
                    Ok(answer["result"].take())
                } else {
                    Err(answer["error"].to_string())
                };
            }
        }
    }

    fn evaluate(&mut self, expression: &str) -> Result<Value, String> {
        let mut result = self.call(
            "Runtime.evaluate",
            &json!({"expression": expression, "returnByValue": true, "awaitPromise": true}),
        )?;
        Ok(result["result"]["value"].take())
    }
}

fn record(browser: &str, ffmpeg: &str) -> Result<i32, String> {
    let mut child = Command::new("/bin/sh")
        .args([
            "-c",
            "exec \"$0\" \"$@\" 3<&0 4>&1 0</dev/null 1>/dev/null 2>&1",
            browser,
        ])
        .args([
            "--headless",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            "--hide-scrollbars",
            "--force-device-scale-factor=1",
            "--user-data-dir=/tmp/profile",
            "--remote-debugging-pipe",
            "about:blank",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let input = child.stdin.take().ok_or("no pipe")?;
    let output = BufReader::new(child.stdout.take().ok_or("no pipe")?);
    let mut chrome = Browser {
        child,
        input,
        output,
        last: 0,
        session: None,
    };
    let code = frames(&mut chrome, ffmpeg);
    let _ = chrome.child.kill();
    code
}

fn frames(chrome: &mut Browser, ffmpeg: &str) -> Result<i32, String> {
    let target = chrome.call("Target.createTarget", &json!({"url": "about:blank"}))?;
    let attached = chrome.call(
        "Target.attachToTarget",
        &json!({"targetId": target["targetId"], "flatten": true}),
    )?;
    chrome.session = attached["sessionId"].as_str().map(String::from);
    chrome.call(
        "Emulation.setDeviceMetricsOverride",
        &json!({"width": WIDTH, "height": HEIGHT, "deviceScaleFactor": 1, "mobile": false}),
    )?;
    chrome.call("Page.navigate", &json!({"url": "file:///in/page.html"}))?;
    chrome.evaluate("new Promise((done) => { const wait = () => location.protocol === 'file:' && document.readyState === 'complete' ? done() : setTimeout(wait, 20); wait(); })")?;
    let length = chrome.evaluate(LENGTH)?.as_f64().unwrap_or(0.0);
    if length <= 0.0 {
        return Ok(4);
    }
    if length > MAX_SECONDS * 1000.0 {
        return Ok(3);
    }
    let mut encoder = Command::new(ffmpeg)
        .args([
            "-loglevel",
            "error",
            "-y",
            "-f",
            "image2pipe",
            "-c:v",
            "mjpeg",
            "-framerate",
            "30",
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "libvpx",
            "-b:v",
            "2M",
            "-deadline",
            "realtime",
            "-cpu-used",
            "4",
            "/out/video.webm",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut feed = encoder.stdin.take().ok_or("no pipe")?;
    let count = ((length / 1000.0) * FPS).ceil().max(1.0);
    let mut frame = 0.0;
    while frame < count {
        chrome.evaluate(&format!("({SEEK})({})", frame * 1000.0 / FPS))?;
        let shot = chrome.call(
            "Page.captureScreenshot",
            &json!({"format": "jpeg", "quality": 90}),
        )?;
        let picture = STANDARD
            .decode(shot["data"].as_str().ok_or("no picture")?)
            .map_err(|e| e.to_string())?;
        feed.write_all(&picture).map_err(|e| e.to_string())?;
        frame += 1.0;
    }
    drop(feed);
    Ok(i32::from(
        !encoder.wait().map_err(|e| e.to_string())?.success(),
    ))
}

fn main() {
    let mut arguments = std::env::args().skip(1);
    let code = match (arguments.next(), arguments.next()) {
        (Some(browser), Some(ffmpeg)) => record(&browser, &ffmpeg).unwrap_or(1),
        _ => 1,
    };
    std::process::exit(code);
}
