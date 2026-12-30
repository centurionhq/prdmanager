//! Rust against what Node made of the same designs (`fixtures/parity.json`, written and kept current by
//! `packages/server/tests/unit/export-rust-parity.test.ts`). No browser: what each export hands to the
//! renderer is compared, and the renderer answers the same on both sides.

use std::cell::RefCell;
use std::fmt::Write as _;
use std::io::{Cursor, Read};

use base64::{engine::general_purpose::STANDARD, Engine};
use prdm_export::render::{Draw, RenderError};
use prdm_export::{
    export, markdown, Cancel, Design, DesignTokens, Files, Format, MarkdownDesign,
    MarkdownDocument, Request, Viewport,
};
use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

fn golden() -> Value {
    serde_json::from_str(include_str!("fixtures/parity.json")).expect("the parity file")
}

fn text(value: &Value) -> String {
    value.as_str().expect("text").to_owned()
}

fn files(value: &Value) -> Files {
    value
        .as_object()
        .expect("files")
        .iter()
        .map(|(path, content)| (path.clone(), text(content)))
        .collect()
}

/// Draws nothing and keeps what it was given.
struct Recorder {
    layout: Value,
    drawn: RefCell<Vec<String>>,
}

impl Recorder {
    fn keep(&self, kind: &str, html: &str) -> Option<String> {
        let nonce = Regex::new("'nonce-([^']+)'")
            .expect("pattern")
            .captures(html)
            .map(|found| found[1].to_owned());
        let page = nonce
            .as_ref()
            .map_or_else(|| html.to_owned(), |n| html.replace(n, "NONCE"));
        let mut hash = String::new();
        for byte in Sha256::digest(page) {
            let _ = write!(hash, "{byte:02x}");
        }
        self.drawn.borrow_mut().push(format!("{kind} {hash}"));
        nonce
    }
}

impl Draw for Recorder {
    fn png(&self, html: &str, width: u32, height: u32, _: &Cancel) -> Result<Vec<u8>, RenderError> {
        self.keep(&format!("png {width}x{height}"), html);
        Ok(b"png".to_vec())
    }

    fn dom(&self, html: &str, _: u32, _: u32, _: &Cancel) -> Result<String, RenderError> {
        let nonce = self.keep("dom", html).expect("a nonce");
        let layout = self.layout.to_string().replace('<', "\\u003c");
        Ok(format!(
            "<html><script id=\"{nonce}\" type=\"application/json\">{layout}</script></html>"
        ))
    }

    fn pdf(&self, html: &str, _: &Cancel) -> Result<Vec<u8>, RenderError> {
        self.keep("pdf", html);
        Ok(b"pdf".to_vec())
    }

    fn video(&self, html: &str, _: &Cancel) -> Result<Vec<u8>, RenderError> {
        self.keep("video", html);
        Ok(b"webm".to_vec())
    }
}

fn unzip(content: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut zip = zip::ZipArchive::new(Cursor::new(content)).expect("a zip");
    (0..zip.len())
        .map(|i| {
            let mut entry = zip.by_index(i).expect("an entry");
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).expect("content");
            (entry.name().expect("a name").into_owned(), bytes)
        })
        .collect()
}

fn entries(content: &[u8]) -> Value {
    let picture = Regex::new(r"\.(png|jpg|gif|webp)$").expect("pattern");
    let entries: Map<String, Value> = unzip(content)
        .into_iter()
        .map(|(name, bytes)| {
            let content = if picture.is_match(&name) {
                STANDARD.encode(bytes)
            } else {
                String::from_utf8_lossy(&bytes).into_owned()
            };
            (name, content.into())
        })
        .collect();
    entries.into()
}

fn all(xml: &str, pattern: &str) -> Vec<String> {
    Regex::new(pattern)
        .expect("pattern")
        .captures_iter(xml)
        .map(|found| {
            let groups: Vec<&str> = found
                .iter()
                .skip(1)
                .map(|g| g.map_or("", |m| m.as_str()))
                .collect();
            groups.join(",")
        })
        .collect()
}

fn slide_facts(content: &[u8]) -> Value {
    let zip: std::collections::BTreeMap<String, Vec<u8>> = unzip(content).into_iter().collect();
    let xml = |name: &str| {
        zip.get(name)
            .map(|b| String::from_utf8_lossy(b).into_owned())
    };
    let slides: Vec<Value> = (1..)
        .map_while(|n| Some((n, xml(&format!("ppt/slides/slide{n}.xml"))?)))
        .map(|(n, slide)| {
            let mut notes = xml(&format!("ppt/notesSlides/notesSlide{n}.xml"))
                .map_or_else(Vec::new, |x| all(&x, "<a:t>([^<]*)</a:t>"));
            notes.pop();
            notes.retain(|note| !note.is_empty());
            let mut spacing = all(&slide, r#"<a:spcPts val="(\d+)""#);
            spacing.dedup();
            let mut boxes = all(
                &slide,
                r#"<a:off x="(-?\d+)" y="(-?\d+)"/><a:ext cx="(\d+)" cy="(\d+)"/>"#,
            );
            boxes.remove(0);
            json!({
                "text": all(&slide, "<a:t>([^<]*)</a:t>"),
                "boxes": boxes,
                "runs": all(&slide, r#"<a:rPr lang="en-US"([^>]*?) dirty="0">"#),
                "colors": all(&slide, r#"srgbClr val="(\w+)""#),
                "fonts": all(&slide, r#"<a:latin typeface="([^"]*)""#),
                "bullets": all(&slide, r"<a:(buChar|buAutoNum)([^>]*)/>"),
                "spacing": spacing,
                "notes": notes,
            })
        })
        .collect();
    slides.into()
}

fn design(case: &Value) -> Design {
    Design {
        title: text(&case["title"]),
        deck: case["deck"].as_bool().expect("a flag"),
        files: files(&case["files"]),
        images: files(&case["images"]),
        tokens_css: case["tokensCss"].as_str().map(String::from),
        tokens: (!case["tokens"].is_null())
            .then(|| DesignTokens::parse(&case["tokens"].to_string()).expect("valid tokens")),
        revision: 3,
        section: Some("Alcance [1]".into()),
    }
}

fn made(design: &Design, layout: &Value, name: &str) -> Value {
    let (format, viewport) = match name {
        "html" => (Format::Html, Viewport::Desktop),
        "react" => (Format::React, Viewport::Desktop),
        "zip" => (Format::Zip, Viewport::Desktop),
        "handoff" => (Format::Handoff, Viewport::Desktop),
        "pdf" => (Format::Pdf, Viewport::Desktop),
        "png" => (Format::Png, Viewport::Desktop),
        "png_mobile" => (Format::Png, Viewport::Mobile),
        "pptx" => (Format::Pptx, Viewport::Desktop),
        "webm" => (Format::Webm, Viewport::Desktop),
        other => panic!("unknown export {other}"),
    };
    let renderer = Recorder {
        layout: layout.clone(),
        drawn: RefCell::default(),
    };
    let mut request = Request::new(format);
    request.viewport = viewport;
    let file = match export(&renderer, design, &request, &Cancel::new()) {
        Ok(file) => file,
        Err(error) => return json!({"error": error.code()}),
    };
    let string = || String::from_utf8(file.content.clone()).expect("text");
    match format {
        Format::Html | Format::React => json!({"content": string(), "notes": file.notes}),
        Format::Zip | Format::Handoff => {
            json!({"entries": entries(&file.content), "notes": file.notes})
        }
        Format::Pptx => {
            json!({"notes": file.notes, "drawn": *renderer.drawn.borrow(), "slides": slide_facts(&file.content)})
        }
        _ => json!({"notes": file.notes, "drawn": *renderer.drawn.borrow()}),
    }
}

#[test]
fn every_export_is_what_node_makes() {
    let golden = golden();
    let mut different = Vec::new();
    for case in golden["designs"].as_array().expect("designs") {
        let design = design(case);
        for (name, expected) in case["expected"].as_object().expect("exports") {
            let got = made(&design, &case["layout"], name);
            if got != *expected {
                let what = format!("{}/{name}", text(&case["name"]));
                different.push(format!(
                    "{what}\n  node: {expected:.600}\n  rust: {got:.600}"
                ));
            }
        }
    }
    assert!(different.is_empty(), "{}", different.join("\n"));
}

#[test]
fn tag_soup_is_cleaned_as_node_cleans_it() {
    let golden = golden();
    let pages = golden["pages"].as_array().expect("pages");
    let different: Vec<String> = pages
        .iter()
        .filter_map(|case| {
            let mut design = Design::new("soup");
            design.deck = true;
            design.files = Files::from([
                ("index.html".into(), text(&case["html"])),
                ("x.html".into(), String::new()),
                ("s.css".into(), "a{color:red}".into()),
            ]);
            design.images = Files::from([("assets/dot.png".into(), pixel(&golden))]);
            let mut request = Request::new(Format::Html);
            request.screen = None;
            let file = export(
                &prdm_export::render::Renderer::unavailable(),
                &design,
                &request,
                &Cancel::new(),
            )
            .expect("a page");
            let got = String::from_utf8(file.content).expect("text");
            (got != text(&case["expected"])).then(|| {
                format!(
                    "{}\n  node: {}\n  rust: {got}",
                    case["html"], case["expected"]
                )
            })
        })
        .collect();
    assert!(
        different.is_empty(),
        "{} of {} differ:\n{}",
        different.len(),
        pages.len(),
        different[..different.len().min(3)].join("\n")
    );
}

fn pixel(golden: &Value) -> String {
    text(&golden["designs"][0]["images"]["assets/dot.png"])
}

#[test]
fn markdown_is_what_node_makes() {
    for case in golden()["markdown"].as_array().expect("cases") {
        let document = MarkdownDocument {
            title: text(&case["document"]["title"]),
            markdown: text(&case["document"]["markdown"]),
        };
        let designs: Vec<MarkdownDesign> = case["designs"]
            .as_array()
            .expect("designs")
            .iter()
            .map(|d| MarkdownDesign {
                title: text(&d["title"]),
                kind: text(&d["kind"]),
                section_anchor: d["sectionAnchor"].as_str().map(String::from),
                revision: u32::try_from(d["revision"].as_u64().expect("number")).expect("small"),
                files: d["files"]
                    .as_array()
                    .expect("files")
                    .iter()
                    .map(text)
                    .collect(),
            })
            .collect();
        let file = markdown(&document, &designs);
        assert_eq!(
            String::from_utf8_lossy(&file.content),
            text(&case["expected"])
        );
    }
}

#[test]
fn token_values_are_allowed_as_node_allows_them() {
    let different: Vec<String> = golden()["tokens"]
        .as_array()
        .expect("cases")
        .iter()
        .filter(|case| {
            let kind = text(&case["kind"]);
            let mut tokens = json!({"color": {"light": {}, "dark": {}}, "typography": {}, "spacing": {}, "radius": {}, "shadow": {}});
            let group = if kind == "color" { &mut tokens["color"]["light"] } else { &mut tokens[&kind] };
            group["--a"] = case["value"].clone();
            DesignTokens::parse(&tokens.to_string()).is_ok() != case["ok"].as_bool().expect("flag")
        })
        .map(ToString::to_string)
        .collect();
    assert!(different.is_empty(), "{different:?}");
}

#[test]
fn a_screen_that_costs_too_much_is_refused() {
    let mut design = Design::new("deep");
    design
        .files
        .insert("index.html".into(), "<div>".repeat(100_000));
    let refused = export(
        &prdm_export::render::Renderer::unavailable(),
        &design,
        &Request::new(Format::Html),
        &Cancel::new(),
    );
    assert_eq!(refused.expect_err("refused").code(), "design_too_complex");
}

#[test]
fn nothing_is_drawn_without_isolation() {
    let mut design = Design::new("x");
    design.files.insert("index.html".into(), "<p>x</p>".into());
    for format in [Format::Png, Format::Pdf, Format::Webm] {
        let refused = export(
            &prdm_export::render::Renderer::unavailable(),
            &design,
            &Request::new(format),
            &Cancel::new(),
        );
        assert_eq!(
            refused.expect_err("refused").code(),
            "isolation_unavailable"
        );
    }
}
