//! Port of `export/pptx.ts`: a slide per slide with its speaker notes. The text is editable, in boxes where
//! the design puts it; everything else is a picture behind them, and what stayed in the picture is said.
//!
//! Where the text is can only be known by laying the page out, so a script of ours ([`LAYOUT_SCRIPT`]), the
//! only one the page's policy lets run, reads it inside the isolated renderer. What comes back is bounded and
//! checked before anything is made of it. The file is written by [`package`] instead of pptxgenjs.

mod package;

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::page::{at_end_of_body, POLICY};
use crate::pdf::{deck_screen, DECK_CSS};
use crate::render::{Cancel, Draw, RenderError};
use crate::{Design, Error};

/// The very script Node runs; a test holds the two equal.
pub const LAYOUT_SCRIPT: &str = include_str!("layout.js");

/// What the pictures of one deck may weigh together.
const MAX_PICTURE_BYTES: usize = 40 * 1024 * 1024;
/// What all the drawings of one deck may take together: there are as many as slides.
const DEADLINE: Duration = Duration::from_mins(5);
const SIZE: (u32, u32) = (1280, 720);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
// What the in-page script says of a run of text.
#[allow(clippy::struct_excessive_bools)]
struct Run {
    text: String,
    font: String,
    size: f64,
    color: String,
    bold: bool,
    italic: bool,
    underline: bool,
    break_line: bool,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Align {
    Left,
    Center,
    Right,
    Justify,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
// The words the script answers with.
#[allow(clippy::enum_variant_names)]
enum Bullet {
    None,
    Bullet,
    Number,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TextBox {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    align: Align,
    line_height: f64,
    bullet: Bullet,
    number: u32,
    runs: Vec<Run>,
}

#[derive(Debug, Deserialize)]
struct Slide {
    boxes: Vec<TextBox>,
    /// How many things of each kind stayed in the picture, in the order the script counts them.
    flat: serde_json::Map<String, serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct Layout {
    slides: Vec<Slide>,
}

fn run_is_bounded(run: &Run) -> bool {
    run.text.encode_utf16().count() <= 5_000
        && run.font.encode_utf16().count() <= 200
        && (1.0..=1_000.0).contains(&run.size)
        && run.color.len() == 6
        && run
            .color
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'A'..=b'F').contains(&c))
}

/// What zod checks in `pptx.ts`.
fn is_bounded(layout: &Layout) -> bool {
    let measure = |v: f64| (-10_000.0..=20_000.0).contains(&v);
    let text_box = |b: &TextBox| {
        [b.x, b.y, b.w, b.h].into_iter().all(measure)
            && (0.0..=2_000.0).contains(&b.line_height)
            && (1..=10_000).contains(&b.number)
            && (1..=500).contains(&b.runs.len())
            && b.runs.iter().all(run_is_bounded)
    };
    layout.slides.len() <= 100
        && layout.slides.iter().all(|slide| {
            slide.boxes.len() <= 300
                && slide.boxes.iter().all(text_box)
                && slide.flat.iter().all(|(kind, count)| {
                    kind.len() <= 20 && count.as_u64().is_some_and(|c| c <= 10_000)
                })
        })
}

pub(crate) fn nonce() -> Result<String, Error> {
    let mut bytes = [0_u8; 18];
    getrandom::fill(&mut bytes).map_err(|_| Error::Render(RenderError::Failed))?;
    Ok(bytes.iter().fold(String::new(), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    }))
}

/// The deck's page with our script after it: reading every slide (`show` -1), or showing only the one to be
/// pictured.
fn scripted(html: &str, nonce: &str, show: i64) -> Result<String, Error> {
    let policy = POLICY.replacen(
        "default-src 'none';",
        &format!("default-src 'none'; script-src 'nonce-{nonce}';"),
        1,
    );
    let script =
        format!("<script nonce=\"{nonce}\">({LAYOUT_SCRIPT})(\"{nonce}\", {show});</script>");
    at_end_of_body(
        &html.replacen(POLICY, &policy, 1),
        &format!("<style>{DECK_CSS}</style>{script}"),
    )
}

fn read_layout(renderer: &dyn Draw, html: &str, cancel: &Cancel) -> Result<Layout, Error> {
    let nonce = nonce()?;
    let tree = renderer.dom(&scripted(html, &nonce, -1)?, SIZE.0, SIZE.1, cancel)?;
    let opening = format!("<script id=\"{nonce}\" type=\"application/json\">");
    tree.split_once(&opening)
        .and_then(|(_, rest)| rest.split_once("</script>"))
        .and_then(|(answer, _)| serde_json::from_str::<Layout>(answer).ok())
        .filter(is_bounded)
        .ok_or(Error::DesignTooComplex)
}

fn flattened(slide: &Slide, number: usize) -> Option<String> {
    let names: BTreeMap<&str, (&str, &str)> = BTreeMap::from([
        ("dibujo", ("dibujo", "dibujos")),
        ("imagen", ("imagen", "imágenes")),
        (
            "control",
            ("control de formulario", "controles de formulario"),
        ),
        ("texto", ("texto con efectos", "textos con efectos")),
    ]);
    let kept: Vec<String> = slide
        .flat
        .iter()
        .filter_map(|(kind, count)| {
            let count = count.as_u64().filter(|&c| c > 0)?;
            let (one, many) = names.get(kind.as_str()).unwrap_or(&names["texto"]);
            Some(format!("{count} {}", if count == 1 { one } else { many }))
        })
        .collect();
    (!kept.is_empty()).then(|| {
        format!(
            "En la diapositiva {number} van como imagen de fondo: {}.",
            kept.join(", ")
        )
    })
}

fn build(
    renderer: &dyn Draw,
    design: &Design,
    cancel: &Cancel,
) -> Result<(Vec<u8>, Vec<String>), Error> {
    let (html, said) = deck_screen(design)?;
    let layout = read_layout(renderer, &html, cancel)?;
    if layout.slides.len() != said.len() {
        return Err(Error::DesignTooComplex);
    }
    let mut pages = Vec::new();
    let mut weight = 0;
    let mut notes = Vec::new();
    for ((index, slide), speech) in (0_i64..).zip(layout.slides).zip(said) {
        let page = scripted(&html, &nonce()?, index)?;
        let picture = renderer.png(&page, SIZE.0, SIZE.1, cancel)?;
        weight += picture.len();
        if weight > MAX_PICTURE_BYTES {
            return Err(Error::ExportTooLarge);
        }
        notes.extend(flattened(&slide, pages.len() + 1));
        pages.push(package::Page {
            slide,
            picture,
            notes: speech,
        });
    }
    notes.truncate(100);
    let content = package::write(&design.title, &pages).map_err(|_| Error::ExportTooLarge)?;
    Ok((content, notes))
}

/// # Errors
/// [`Error::ExportTooSlow`] when all the drawings take longer than their deadline, and those of the screen and
/// of the renderer.
pub fn export(
    renderer: &dyn Draw,
    design: &Design,
    cancel: &Cancel,
) -> Result<(Vec<u8>, Vec<String>), Error> {
    let deadline = Instant::now() + DEADLINE;
    build(renderer, design, &cancel.until(deadline)).map_err(|error| {
        if Instant::now() >= deadline && !cancel.is_cancelled() {
            Error::ExportTooSlow
        } else {
            error
        }
    })
}
