//! What the library must not let through or must refuse, without Node. Parity with the TypeScript is
//! `differential.rs`.

use std::fs;
use std::path::Path;

use prdm_design_html::checks::Code;
use prdm_design_html::patch::{apply_patch, Patch};
use prdm_design_html::sanitize::{sanitize_html, sanitize_svg, Files, TOO_COMPLEX};

fn served(source: &str) -> String {
    sanitize_html(source, "index.html", &Files::new(), &Files::new())
}

#[test]
fn serves_nothing_that_runs_or_leaves_from_the_hostile_screens() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/server/tests/fixtures/malicious-design");
    let mut read = 0;
    for entry in fs::read_dir(fixtures).expect("the fixtures") {
        let path = entry.expect("a fixture").path();
        let Ok(source) = fs::read_to_string(&path) else {
            continue;
        };
        read += 1;
        let out = served(&source).to_lowercase();
        for forbidden in ["<script", "<iframe", "<object", "<base", "@import", "<!--"] {
            assert!(
                !out.contains(forbidden),
                "{forbidden} in {}",
                path.display()
            );
        }
    }
    assert!(read > 0);
}

#[test]
fn refuses_markup_that_is_expensive_to_read() {
    for hostile in [
        "<div>".repeat(2_000),
        format!("<table>{}", "<b>x</b>".repeat(10_000)),
        "<br>".repeat(30_000),
    ] {
        assert_eq!(served(&hostile), TOO_COMPLEX);
        assert_eq!(sanitize_svg(&format!("<svg>{hostile}")), None);
    }
}

#[test]
fn reads_white_space_in_a_url_as_css_does() {
    // U+0085 is white space to Rust and not to CSS nor to JavaScript: this is not a fragment.
    let screen = "<svg data-cn-id=\"a\"><path data-cn-id=\"b\"/></svg>";
    let patch: Patch = serde_json::from_str(
        "{\"kind\":\"set-attributes\",\"id\":\"a\",\"attributes\":{\"fill\":\"url(\\u0085#x)\"}}",
    )
    .expect("a patch");
    let refused = apply_patch(screen, &patch).expect_err("refused");
    assert_eq!(refused.code, Code::InvalidValue);
}

#[test]
fn takes_no_operation_outside_the_closed_set() {
    for unknown in [
        r#"{"kind":"set-html","id":"a","html":"<p>"}"#,
        r#"{"kind":"remove","id":"a","html":"<p>"}"#,
        r#"{"kind":"set-block","id":"a","block":"script"}"#,
    ] {
        assert!(serde_json::from_str::<Patch>(unknown).is_err(), "{unknown}");
    }
}

#[test]
fn text_scans_do_not_repeat_work_per_match() {
    use prdm_design_html::deck::check_deck;
    use prdm_design_html::lint::{colors_in, lint_design};

    let colors = (0..60_000)
        .map(|n| format!("#{n:06x}"))
        .collect::<Vec<_>>()
        .join(" ");
    assert_eq!(colors_in(&colors).len(), 60_000);
    let sheet = format!("a {{ background: linear-gradient({colors}) }}");
    assert!(!lint_design(&[("s.css", &sheet)], &["1,2,3".to_owned()]).is_empty());
    let slides = "<div><section class=slide></section></div>".repeat(9_000);
    assert_eq!(check_deck(&slides).expect("readable").len(), 2);
}
