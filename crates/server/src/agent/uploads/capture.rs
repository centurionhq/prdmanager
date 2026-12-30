//! A screen with what the person drew on it, as an image (`export/annotation-capture.ts`): the sanitized
//! page of the HTML export with our drawing over it, only ever drawn isolated.

use std::fmt::Write;

use serde::Deserialize;
use uuid::Uuid;

/// `--paro`, as the board draws the marks.
const INK: &str = "#b8322a";

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Point {
    x: f64,
    y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Tool {
    Rect,
    Arrow,
    Text,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Mark {
    number: f64,
    tool: Tool,
    from: Point,
    to: Point,
    #[serde(default, deserialize_with = "present")]
    note: Option<String>,
}

/// `annotationCaptureSchema`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Capture {
    design_id: String,
    pub(super) path: String,
    #[serde(default, deserialize_with = "present")]
    pub(super) slide: Option<String>,
    width: f64,
    height: f64,
    marks: Vec<Mark>,
}

/// An optional field of zod takes no `null`.
fn present<'de, D: serde::Deserializer<'de>>(from: D) -> Result<Option<String>, D::Error> {
    String::deserialize(from).map(Some)
}

fn integer(value: f64, min: f64, max: f64) -> bool {
    value.fract() == 0.0 && (min..=max).contains(&value)
}

/// `isDesignPath`.
fn is_design_path(path: &str) -> bool {
    let segment = |part: &str| {
        part.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    path.len() <= crate::design::limits::MAX_PATH_LENGTH
        && path.split('/').count() <= crate::design::limits::MAX_PATH_DEPTH
        && path.split('/').all(segment)
        && path
            .rsplit_once('.')
            .is_some_and(|(_, end)| ["html", "css", "svg", "md", "json", "txt"].contains(&end))
}

fn is_slide_id(id: &str) -> bool {
    id.len() <= 64
        && id.starts_with(|c: char| c.is_ascii_alphabetic())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
}

impl Capture {
    /// The design it names, if the whole request holds.
    pub(super) fn check(&self) -> Option<Uuid> {
        let point = |point: Point| {
            [point.x, point.y]
                .iter()
                .all(|side| (-10_000.0..=20_000.0).contains(side))
        };
        let mark = |mark: &Mark| {
            integer(mark.number, 1.0, 999.0)
                && point(mark.from)
                && point(mark.to)
                && mark
                    .note
                    .as_ref()
                    .is_none_or(|note| note.encode_utf16().count() <= 200)
        };
        let holds = is_design_path(&self.path)
            && self.slide.as_deref().is_none_or(is_slide_id)
            && integer(self.width, 200.0, 4_000.0)
            && integer(self.height, 100.0, 10_000.0)
            && (1..=30).contains(&self.marks.len())
            && self.marks.iter().all(mark);
        let id = Uuid::try_parse(&self.design_id).ok()?;
        (holds && self.design_id.len() == 36).then_some(id)
    }

    /// Both checked to be whole and positive.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub(super) fn size(&self) -> (u32, u32) {
        (self.width as u32, self.height as u32)
    }

    /// The name of the picture, before it is made safe.
    pub(super) fn name(&self) -> String {
        let path = self.path.strip_suffix(".html").unwrap_or(&self.path);
        format!("captura-{}.png", path.replace('/', "-"))
    }
}

/// Inline and `!important`: the design's stylesheet cannot hide or move what was drawn.
fn style(rules: &str) -> String {
    let rules: Vec<String> = rules
        .split(';')
        .map(|rule| format!("{rule}!important"))
        .collect();
    format!("style=\"{}\"", rules.join(";"))
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn drawing(mark: &Mark) -> String {
    let Mark {
        from,
        to,
        tool,
        number,
        note,
    } = mark;
    let line = format!(
        "fill:none;stroke:{INK};stroke-width:3;opacity:1;visibility:visible;display:inline"
    );
    let solid = format!("fill:{INK};stroke:none;opacity:1;visibility:visible;display:inline");
    let words = "fill:#ffffff;stroke:none;font:700 14px sans-serif;opacity:1;visibility:visible;display:inline";
    let caption = format!("fill:{INK};stroke:#ffffff;stroke-width:4;paint-order:stroke;font:600 16px sans-serif;opacity:1;visibility:visible;display:inline");
    let (left, top) = (from.x.min(to.x), from.y.min(to.y));
    let mut shape = match tool {
        Tool::Rect => format!(
            "<rect x=\"{left}\" y=\"{top}\" width=\"{}\" height=\"{}\" {}/>",
            (to.x - from.x).abs(),
            (to.y - from.y).abs(),
            style(&line)
        ),
        Tool::Arrow => {
            let angle = (to.y - from.y).atan2(to.x - from.x);
            let wing = |turn: f64| {
                format!(
                    "{},{}",
                    to.x - 16.0 * (angle + turn).cos(),
                    to.y - 16.0 * (angle + turn).sin()
                )
            };
            format!(
                "<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\" {}/><polygon points=\"{},{} {} {}\" {}/>",
                from.x,
                from.y,
                to.x,
                to.y,
                style(&line),
                to.x,
                to.y,
                wing(0.45),
                wing(-0.45),
                style(&solid)
            )
        }
        Tool::Text => String::new(),
    };
    let (x, y) = if *tool == Tool::Rect {
        (left, top)
    } else {
        (from.x, from.y)
    };
    let _ = write!(
        shape,
        "<circle cx=\"{x}\" cy=\"{y}\" r=\"12\" {}/><text x=\"{x}\" y=\"{}\" text-anchor=\"middle\" {}>{number}</text>",
        style(&solid),
        y + 5.0,
        style(words)
    );
    if let Some(note) = note.as_deref().filter(|note| !note.is_empty()) {
        let _ = write!(
            shape,
            "<text x=\"{}\" y=\"{}\" {}>{}</text>",
            x + 18.0,
            y + 6.0,
            style(&caption),
            escape(note)
        );
    }
    shape
}

/// The screen with the marks drawn over it; of a deck, only the slide that was marked.
pub(super) fn annotated(
    screen: String,
    deck: bool,
    capture: &Capture,
) -> Result<String, prdm_export::Error> {
    let screen = match capture.slide.as_deref().filter(|_| deck) {
        Some(slide) => prdm_export::at_end_of_body(
            &screen,
            &format!("<style>body > section.slide:not(#{slide}){{display:none!important}}</style>"),
        )?,
        None => screen,
    };
    let (width, height) = capture.size();
    let over = style(&format!("position:fixed;left:0;top:0;width:{width}px;height:{height}px;margin:0;padding:0;transform:none;z-index:2147483647;display:block;opacity:1;visibility:visible"));
    let marks: String = capture.marks.iter().map(drawing).collect();
    prdm_export::at_end_of_body(
        &screen,
        &format!("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {width} {height}\" {over}>{marks}</svg>"),
    )
}
