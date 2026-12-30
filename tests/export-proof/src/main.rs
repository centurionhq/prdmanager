//! `export-proof <sanitize|preview|export|network|limits|bounds|idle|video-driver>`, run from the crate's directory.

use std::collections::BTreeMap;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use export_proof::export::{self, Design};
use export_proof::render::Renderer;
use export_proof::sanitize::{sanitize_css, sanitize_svg, sanitized_tree, Files};
use export_proof::{dom, egress, pptx, preview, video};
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    name: String,
    html: String,
    files: Files,
    images: Files,
}

fn read<T: serde::de::DeserializeOwned>(path: &str) -> T {
    serde_json::from_slice(&std::fs::read(path).expect(path)).expect(path)
}

fn put(path: &str, content: &[u8]) {
    let path = Path::new("out").join(path);
    std::fs::create_dir_all(path.parent().expect("a file")).expect("out");
    std::fs::write(path, content).expect("out");
}

fn status(field: &str) -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").expect("proc");
    status
        .lines()
        .find_map(|l| l.strip_prefix(field))
        .and_then(|v| v.split_whitespace().next())
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

fn sanitize_page(html: &str, files: &Files, images: &Files) -> String {
    match sanitized_tree(html, "index.html", files, images) {
        Ok(nodes) => {
            let mut out = String::new();
            dom::serialize(&nodes, 0, false, &mut out);
            out
        }
        Err(_) => "<!DOCTYPE html><html><head></head><body><p>Este diseño es demasiado complejo para mostrarlo.</p></body></html>".into(),
    }
}

fn sanitize() {
    let corpus: Vec<Case> = read("out/corpus.json");
    let pages: Vec<String> = read("out/node/sanitized.json");
    let svg: Vec<Option<String>> = read("out/node/svg.json");
    let css: Vec<String> = read("out/node/css.json");
    let mut differ = [Vec::new(), Vec::new(), Vec::new()];
    for (i, case) in corpus.iter().enumerate() {
        let page = sanitize_page(&case.html, &case.files, &case.images);
        if page != pages[i] {
            put(&format!("diff/{i}.node"), pages[i].as_bytes());
            put(&format!("diff/{i}.rust"), page.as_bytes());
            put(&format!("diff/{i}.source"), case.html.as_bytes());
            differ[0].push(case.name.clone());
        }
        if sanitize_svg(&case.html) != svg[i] {
            differ[1].push(case.name.clone());
        }
        if sanitize_css(&case.html) != css[i] {
            differ[2].push(case.name.clone());
        }
    }
    for (what, list) in ["html", "svg", "css"].iter().zip(&differ) {
        println!(
            "sanitizer {what}: {}/{} identical to Node; first differences: {:?}",
            corpus.len() - list.len(),
            corpus.len(),
            &list[..list.len().min(8)]
        );
    }
    let addresses: Vec<String> = read("out/addresses.json");
    let verdicts: Vec<bool> = read("out/node/addresses.json");
    let same = addresses
        .iter()
        .zip(&verdicts)
        .filter(|(a, v)| egress::is_public(a) == **v)
        .count();
    println!("address rule: {same}/{} identical to Node", addresses.len());
}

/// The same signed link, the same headers and the same page as Node's, for every screen of the fixtures.
fn previews() {
    let designs: Vec<Design> = read("out/fixtures.json");
    let node: serde_json::Value = read("out/node/preview.json");
    let text = |v: &serde_json::Value| v.as_str().expect("text").to_owned();
    let (token, secret, now) = (
        text(&node["token"]),
        text(&node["secret"]),
        node["now"].as_u64().expect("now"),
    );
    let good = preview::verify(&token, &secret, now).is_some();
    let forged = format!("{}A", &token[..token.len() - 1]);
    let refused = preview::verify(&forged, &secret, now).is_none()
        && preview::verify(&token, "other", now).is_none()
        && preview::verify(&token, &secret, now + 601_000).is_none();
    println!("preview token signed by Node: accepted={good}; forged, other secret and expired refused={refused}");
    println!(
        "preview CSP identical: {}",
        preview::content_security_policy("NONCE", "https://app.test") == text(&node["csp"])
    );
    let mut same = 0;
    for design in &designs {
        let entry = design.entry().expect("a screen");
        let mut sanitized = String::new();
        dom::serialize(
            &export::tree(design, entry).expect("a tree"),
            0,
            false,
            &mut sanitized,
        );
        let page = preview::page(&sanitized, &text(&node["bridge"]), "NONCE").expect("a head");
        same += usize::from(page == text(&node["pages"][&design.name]));
    }
    println!("preview pages: {same}/{} identical to Node", designs.len());
}

fn renderer() -> Renderer {
    let home = std::env::var("HOME").expect("HOME");
    let browsers = PathBuf::from(home).join(".cache/ms-playwright");
    Renderer {
        browser: browsers.join(
            "chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell",
        ),
        ffmpeg: browsers.join("ffmpeg-1011/ffmpeg-linux"),
        peak: AtomicU64::new(0),
    }
}

struct Exporter {
    renderer: Renderer,
    peaks: BTreeMap<&'static str, u64>,
    times: BTreeMap<String, u128>,
}

impl Exporter {
    fn attempt(
        &mut self,
        name: &str,
        kind: &'static str,
        make: impl FnOnce(&Renderer) -> Result<Vec<u8>, String>,
    ) {
        let started = Instant::now();
        self.renderer.peak.store(0, Ordering::Relaxed);
        match make(&self.renderer) {
            Ok(content) => put(&format!("rust/{name}"), &content),
            Err(error) => put(&format!("rust/{name}.err"), error.as_bytes()),
        }
        let peak = self.peaks.entry(kind).or_default();
        *peak = (*peak).max(self.renderer.peak.load(Ordering::Relaxed));
        self.times
            .insert(name.to_owned(), started.elapsed().as_millis());
    }
}

fn exports() {
    let designs: Vec<Design> = read("out/fixtures.json");
    let layout_script = std::fs::read_to_string("out/layout-script.js").expect("layout script");
    let mut exporter = Exporter {
        renderer: renderer(),
        peaks: BTreeMap::new(),
        times: BTreeMap::new(),
    };
    for design in &designs {
        let at = |file: &str| format!("{}/{file}", design.name);
        exporter.attempt(&at("export.html"), "none", |_| {
            Ok(export::html(design)?.into_bytes())
        });
        exporter.attempt(&at("component.tsx"), "none", |_| {
            Ok(export::react(design)?.into_bytes())
        });
        exporter.attempt(&at("files.zip"), "none", |_| Ok(export::zip(design)?));
        exporter.attempt(&at("handoff.zip"), "none", |_| Ok(export::handoff(design)?));
    }
    // The four of our own, then the first three of the repository's, as reference.mjs does.
    for design in designs.iter().take(7) {
        let at = |file: &str| format!("{}/{file}", design.name);
        exporter.attempt(&at("print.pdf"), "pdf", |r| {
            r.pdf(&export::printable(design)?)
        });
        for (viewport, width, height) in [
            ("desktop", 1440, 900),
            ("tablet", 834, 1112),
            ("mobile", 375, 812),
        ] {
            exporter.attempt(&at(&format!("{viewport}.png")), "png", |r| {
                r.png(&export::html(design)?, width, height)
            });
        }
        if design.is_deck() {
            exporter.attempt(&at("deck.pptx"), "pptx", |r| {
                pptx::export(r, design, &layout_script)
            });
        }
        if design.name == "animation" {
            exporter.attempt(&at("video.webm"), "video", |r| {
                r.video(&export::html(design)?)
            });
        }
    }
    let metrics = serde_json::json!({"hostPeakRssKiB": status("VmHWM:"), "sandboxPeakBytes": exporter.peaks, "times": exporter.times});
    put(
        "rust/metrics.json",
        serde_json::to_string_pretty(&metrics)
            .expect("json")
            .as_bytes(),
    );
    println!("rust: exports written");
}

/// A page that tries to get out by every door the policy and the sandbox close. It is ours, so the control
/// run outside the sandbox is safe, and proves the listener would have heard it.
fn network() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("listen");
    listener.set_nonblocking(true).expect("nonblocking");
    let port = listener.local_addr().expect("address").port();
    let url = format!("http://127.0.0.1:{port}");
    let page = format!("<!doctype html><link rel=stylesheet href={url}/c><img src={url}/i><iframe src={url}/f></iframe><script>fetch('{url}/s')</script><style>@keyframes a{{to{{opacity:0}}}}p{{animation:a .1s}}</style><p>x</p>");
    let heard = || {
        std::thread::sleep(Duration::from_millis(200));
        let mut count = 0;
        while listener.accept().is_ok() {
            count += 1;
        }
        count
    };
    let r = renderer();
    // Outside: a short-lived headless shell; the server never answers, so it is stopped by its own time budget.
    let mut control = std::process::Command::new(&r.browser)
        .args([
            "--headless",
            "--disable-gpu",
            "--timeout=2000",
            "--dump-dom",
            &format!("data:text/html,<img src={url}/i>"),
        ])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("control");
    std::thread::sleep(Duration::from_secs(3));
    let _ = control.kill();
    let _ = control.wait();
    println!("control (no sandbox): {} connections", heard());
    println!(
        "png: ok={}, connections={}",
        r.png(&page, 200, 200).is_ok(),
        heard()
    );
    println!("pdf: ok={}, connections={}", r.pdf(&page).is_ok(), heard());
    println!(
        "dom: ok={}, connections={}",
        r.dom(&page, 200, 200).is_ok(),
        heard()
    );
    let video = r.video(&page);
    println!(
        "video: ok={} {:?}, connections={}",
        video.is_ok(),
        video.err(),
        heard()
    );
}

fn limits() {
    let r = renderer();
    let shell = |script: &str, timeout: u64| {
        let started = Instant::now();
        let result = r.sandbox(
            "x",
            "o",
            &[],
            Duration::from_secs(timeout),
            &["/bin/sh", "-c", script].map(String::from),
        );
        format!(
            "{:?} in {} ms",
            result.map(|v| v.len()),
            started.elapsed().as_millis()
        )
    };
    println!(
        "deadline kills the group: {}",
        shell("sleep 60 & sleep 60", 2)
    );
    println!(
        "memory cap (2 GiB wanted, 1 GiB allowed): {}",
        shell(
            "head -c 2G /dev/zero | tail >/dev/null && echo k >/out/o",
            40
        )
    );
    println!(
        "file size cap (300 MiB written): {}",
        shell("head -c 300M /dev/zero >/out/o", 40)
    );
    println!(
        "output too large (21 MiB): {}",
        shell("head -c 21M /dev/zero >/out/o", 20)
    );
    println!(
        "output is a link: {}",
        shell("ln -s /etc/hostname /out/o", 20)
    );
    println!(
        "no network interface but lo: {}",
        shell(
            "test \"$(ls /sys/class/net 2>/dev/null)\" = '' && grep -c : /proc/net/dev >/out/o",
            20
        )
    );
    println!(
        "home not visible: {}",
        shell("test ! -e /home/$(id -un)/.ssh && echo k >/out/o", 20)
    );
}

/// Hostile shapes: what the parser costs before a limit stops it.
fn bounds() {
    let attributes: String = (0..90_000).map(|i| format!(" a{i}=1")).collect();
    let cases = [
        ("90k attributes on one tag", format!("<div{attributes}>")),
        ("100k nested divs", "<div>".repeat(100_000)),
        (
            "unclosed <b> with a long style",
            format!(
                "<b style=\"{}\">{}",
                "x".repeat(2_000),
                "<p>y</p>".repeat(20_000)
            ),
        ),
        (
            "table fostering",
            format!("<table>{}", "<b></b>x".repeat(60_000)),
        ),
    ];
    for (name, html) in cases {
        put(
            &format!("bounds/{}.html", name.replace([' ', '<', '>'], "_")),
            html.as_bytes(),
        );
        let started = Instant::now();
        let refused = dom::parse(&html).is_err();
        println!(
            "{name} ({} KiB): refused={refused} in {} ms",
            html.len() / 1024,
            started.elapsed().as_millis()
        );
    }
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match arguments.first().map(String::as_str) {
        Some("video-driver") => std::process::exit(video::drive(&arguments[1], &arguments[2])),
        Some("sanitize") => sanitize(),
        Some("export") => exports(),
        Some("preview") => previews(),
        Some("network") => network(),
        Some("limits") => limits(),
        Some("bounds") => bounds(),
        Some("idle") => println!("rust idle: VmRSS {} KiB", status("VmRSS:")),
        _ => eprintln!("usage: export-proof <sanitize|preview|export|network|limits|bounds|idle>"),
    }
}
