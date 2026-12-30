//! The real browser inside the real sandbox. It needs bubblewrap, a systemd user session and what Playwright
//! installs; without them each test says it was skipped and passes.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::time::Duration;

use prdm_export::render::{Draw, Programs, RenderError, Renderer};
use prdm_export::{export, Cancel, Design, Format, Request};

fn renderer() -> Option<Renderer> {
    let browsers = std::env::var_os("PLAYWRIGHT_BROWSERS_PATH").map_or_else(
        || {
            Path::new(&std::env::var_os("HOME")?)
                .join(".cache/ms-playwright")
                .into()
        },
        |path| Some(PathBuf::from(path)),
    )?;
    let driver = PathBuf::from(env!("CARGO_BIN_EXE_prdm-video-driver"));
    let renderer = Renderer::new(Programs::installed(&browsers, Some(driver)));
    if renderer.available() {
        Some(renderer)
    } else {
        eprintln!("SKIPPED: this machine cannot draw in isolation");
        None
    }
}

/// A page that tries to get out by every door the policy and the sandbox close.
#[test]
fn a_hostile_page_reaches_nothing() {
    let Some(renderer) = renderer() else { return };
    let listener = TcpListener::bind("127.0.0.1:0").expect("listen");
    listener.set_nonblocking(true).expect("nonblocking");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    let page = format!("<!doctype html><link rel=stylesheet href={url}/c><img src={url}/i><iframe src={url}/f></iframe><script>fetch('{url}/s')</script><style>@keyframes a{{to{{opacity:0}}}}p{{animation:a .1s}}</style><p>x</p>");
    let cancel = Cancel::new();
    let png = renderer.png(&page, 200, 200, &cancel).expect("png");
    assert!(png.starts_with(b"\x89PNG"));
    assert!(renderer
        .pdf(&page, &cancel)
        .expect("pdf")
        .starts_with(b"%PDF-"));
    assert!(renderer
        .dom(&page, 200, 200, &cancel)
        .expect("dom")
        .contains("<p>x</p>"));
    if renderer.can_record() {
        assert!(!renderer.video(&page, &cancel).expect("video").is_empty());
    } else {
        eprintln!("SKIPPED: no encoder to record with");
    }
    std::thread::sleep(Duration::from_millis(200));
    assert!(listener.accept().is_err(), "something connected");
}

#[test]
fn a_deck_becomes_a_pptx_and_a_still_page_is_not_recorded() {
    let Some(renderer) = renderer() else { return };
    let mut design = Design::new("Presentación");
    design.deck = true;
    design.files.insert(
        "index.html".into(),
        "<!doctype html><style>.slide{width:1280px;height:720px}</style><section class=\"slide\" id=\"a\"><h1>Hola</h1><aside class=\"notes\">Saludar</aside></section>".into(),
    );
    let cancel = Cancel::new();
    let file = export(&renderer, &design, &Request::new(Format::Pptx), &cancel).expect("pptx");
    assert!(file.content.starts_with(b"PK"));
    if renderer.can_record() {
        let still = export(&renderer, &design, &Request::new(Format::Webm), &cancel);
        assert_eq!(still.expect_err("still").code(), "no_animation");
    }
    cancel.cancel();
    assert_eq!(
        renderer.png("<p>x</p>", 10, 10, &cancel),
        Err(RenderError::Cancelled)
    );
    assert_eq!(
        renderer.png("<p>x</p>", 0, 10, &cancel),
        Err(RenderError::InvalidRequest)
    );
}
