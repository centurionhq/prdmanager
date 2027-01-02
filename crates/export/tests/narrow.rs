//! WO-1420: whether a screen fits 375 px. The browser tests need what `sandbox.rs` needs and are skipped
//! without it.

use std::path::{Path, PathBuf};

use prdm_export::render::{Programs, Renderer};
use prdm_export::{narrow, Cancel, Design, Narrow};

fn renderer() -> Option<Renderer> {
    let browsers = std::env::var_os("PLAYWRIGHT_BROWSERS_PATH").map_or_else(
        || {
            Path::new(&std::env::var_os("HOME")?)
                .join(".cache/ms-playwright")
                .into()
        },
        |path| Some(PathBuf::from(path)),
    )?;
    let renderer = Renderer::new(Programs::installed(&browsers, None));
    if renderer.available() {
        Some(renderer)
    } else {
        eprintln!("SKIPPED: this machine cannot draw in isolation");
        None
    }
}

fn screen(body: &str) -> Design {
    let mut design = Design::new("Pantalla");
    design.files.insert(
        "index.html".into(),
        format!("<!doctype html><html><head><style>*{{box-sizing:border-box;margin:0}}</style></head><body>{body}</body></html>"),
    );
    design
}

fn measured(renderer: &Renderer, body: &str) -> Narrow {
    narrow(renderer, &screen(body), "index.html", &Cancel::new())
}

#[test]
fn without_a_browser_or_a_screen_nothing_is_said_to_fit() {
    let none = Renderer::unavailable();

    assert_eq!(measured(&none, "<p>Hola</p>"), Narrow::NotChecked);
    assert_eq!(
        narrow(&none, &screen(""), "other.html", &Cancel::new()),
        Narrow::NotChecked
    );
}

#[test]
fn what_fits_and_what_scrolls_inside_its_own_box_is_fine() {
    let Some(renderer) = renderer() else { return };

    let body = r#"<p>Hola</p><div style="overflow-x:auto"><table style="width:900px"><tr><td>a</td></tr></table></div>"#;

    assert_eq!(measured(&renderer, body), Narrow::Fits);
}

#[test]
fn the_outermost_element_that_is_too_wide_is_named() {
    let Some(renderer) = renderer() else { return };

    let body = r#"<div class="card wide" data-cn-id="cn-1" style="width:600px"><p>Hola</p></div>"#;

    let Narrow::Overflows(offenders) = measured(&renderer, body) else {
        panic!("it overflows");
    };
    assert_eq!(offenders.len(), 1, "{offenders:?}");
    assert_eq!(offenders[0].element, "div.card.wide");
    assert_eq!(offenders[0].id.as_deref(), Some("cn-1"));
    assert_eq!(offenders[0].right, 600);
}

#[test]
fn a_page_that_hides_its_overflow_and_a_word_that_does_not_break_are_still_found() {
    let Some(renderer) = renderer() else { return };

    for body in [
        r#"<style>html,body{overflow-x:hidden}</style><div style="width:600px">a</div>"#,
        "<p>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</p>",
    ] {
        assert!(
            matches!(measured(&renderer, body), Narrow::Overflows(o) if !o.is_empty()),
            "{body}"
        );
    }
}
