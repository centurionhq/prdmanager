//! What an uploaded file is (`import/file-type.ts`): decided by its content, never by its name or what the
//! request says. An SVG is rebuilt before it is kept.

use std::{borrow::Cow, sync::LazyLock};

use regex::Regex;
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

const MIB: usize = 1024 * 1024;
/// Text and SVG are parsed here, so their size is checked before anything reads them.
const MAX_TEXT_BYTES: usize = MIB;
pub(super) const MAX_IMAGE_BYTES: usize = 5 * MIB;
/// The largest of the three limits: that of a PDF.
pub(super) const MAX_BYTES: usize = 10 * MIB;
const MAX_NAME_UNITS: usize = 200;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Detected<'a> {
    pub(super) media_type: &'static str,
    /// What to keep: the upload as it is, but for an SVG.
    pub(super) content: Cow<'a, [u8]>,
    pub(super) width: Option<i64>,
    pub(super) height: Option<i64>,
}

impl Detected<'_> {
    pub(super) fn max_bytes(&self) -> usize {
        match self.media_type {
            "application/pdf" => MAX_BYTES,
            kind if kind.starts_with("image/") => MAX_IMAGE_BYTES,
            _ => MAX_TEXT_BYTES,
        }
    }

    /// Of an image, the extension of the path a design names it by.
    pub(super) fn extension(&self) -> Option<&'static str> {
        Some(match self.media_type {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/webp" => "webp",
            "image/svg+xml" => "svg",
            _ => return None,
        })
    }

    pub(super) fn is_text(&self) -> bool {
        self.media_type.starts_with("text/") || self.media_type == "application/json"
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Refused {
    TooLarge,
    Unknown,
}

fn le16(content: &[u8], at: usize) -> i64 {
    i64::from(u16::from_le_bytes([content[at], content[at + 1]]))
}

fn be16(content: &[u8], at: usize) -> i64 {
    i64::from(u16::from_be_bytes([content[at], content[at + 1]]))
}

fn png_size(content: &[u8]) -> Option<(i64, i64)> {
    let side = |at: usize| {
        content
            .get(at..at + 4)
            .and_then(|bytes| bytes.try_into().ok())
            .map(|bytes| i64::from(u32::from_be_bytes(bytes)))
    };
    (content.get(12..16) == Some(b"IHDR")).then_some(())?;
    Some((side(16)?, side(20)?))
}

fn gif_size(content: &[u8]) -> Option<(i64, i64)> {
    (content.len() >= 10).then(|| (le16(content, 6), le16(content, 8)))
}

/// The first start-of-frame marker carries it.
fn jpeg_size(content: &[u8]) -> Option<(i64, i64)> {
    let mut at = 2;
    while at + 9 <= content.len() && content[at] == 0xff {
        let marker = content[at + 1];
        if (0xc0..=0xcf).contains(&marker) && ![0xc4, 0xc8, 0xcc].contains(&marker) {
            return Some((be16(content, at + 7), be16(content, at + 5)));
        }
        at += 2 + usize::try_from(be16(content, at + 2)).ok()?;
    }
    None
}

fn webp_size(content: &[u8]) -> Option<(i64, i64)> {
    if content.len() < 30 {
        return None;
    }
    let le24 = |at: usize| le16(content, at) | (i64::from(content[at + 2]) << 16);
    match &content[12..16] {
        b"VP8X" => Some((le24(24) + 1, le24(27) + 1)),
        b"VP8 " => Some((le16(content, 26) & 0x3fff, le16(content, 28) & 0x3fff)),
        b"VP8L" => {
            let bits = le16(content, 21) | (le16(content, 23) << 16);
            Some(((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1))
        }
        _ => None,
    }
}

/// `None` if it is not a raster image; refused if it says it is and has no size.
fn raster(content: &[u8]) -> Option<Result<Detected<'_>, Refused>> {
    let (media_type, size) = if content.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("image/png", png_size(content))
    } else if content.starts_with(&[0xff, 0xd8, 0xff]) {
        ("image/jpeg", jpeg_size(content))
    } else if content.starts_with(b"GIF87a") || content.starts_with(b"GIF89a") {
        ("image/gif", gif_size(content))
    } else if content.starts_with(b"RIFF") && content.get(8..12) == Some(b"WEBP") {
        ("image/webp", webp_size(content))
    } else {
        return None;
    };
    Some(
        size.filter(|(width, height)| *width > 0 && *height > 0)
            .map(|(width, height)| Detected {
                media_type,
                content: content.into(),
                width: Some(width),
                height: Some(height),
            })
            .ok_or(Refused::Unknown),
    )
}

fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("a constant pattern")
}

/// An SVG's own size, from `width`/`height` or else its `viewBox`.
fn svg_size(svg: &str) -> (Option<i64>, Option<i64>) {
    static WIDTH: LazyLock<Regex> = LazyLock::new(|| pattern(r#" width="([^"]*)""#));
    static HEIGHT: LazyLock<Regex> = LazyLock::new(|| pattern(r#" height="([^"]*)""#));
    static VIEW_BOX: LazyLock<Regex> = LazyLock::new(|| pattern(r#" viewBox="([^"]*)""#));
    static LENGTH: LazyLock<Regex> = LazyLock::new(|| pattern(r"^([0-9]+(?:\.[0-9]+)?)(?:px)?$"));
    let root = &svg[..svg.find('>').map_or(0, |at| at + 1)];
    let attribute = |name: &Regex| -> Option<&str> { Some(name.captures(root)?.get(1)?.as_str()) };
    // A side too large for its column is none: Node would fail on it.
    #[allow(clippy::cast_possible_truncation)]
    let whole = |side: f64| Some((side + 0.5).floor() as i64).filter(|side| *side != 0);
    let length = |name: &Regex| {
        let value = LENGTH.captures(attribute(name)?)?.get(1)?.as_str();
        whole(value.parse().ok()?)
    };
    let view_box: Vec<f64> = attribute(&VIEW_BOX).map_or_else(Vec::new, |value| {
        value
            .trim()
            .split(|c: char| c.is_whitespace() || c == ',')
            .filter(|part| !part.is_empty())
            .map(|part| part.parse().unwrap_or(f64::NAN))
            .collect()
    });
    let from_box = |index: usize| {
        (view_box.len() == 4 && view_box[index] > 0.0)
            .then(|| whole(view_box[index]))
            .flatten()
    };
    (
        length(&WIDTH).or_else(|| from_box(2)),
        length(&HEIGHT).or_else(|| from_box(3)),
    )
}

fn text_file(content: &[u8]) -> Option<Detected<'_>> {
    /// The XML prolog and comments that may come before an SVG's root.
    static BEFORE_SVG: LazyLock<Regex> = LazyLock::new(|| {
        pattern(r"(?i)^(?:[\s\x{feff}]|<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE svg[^>]*>)*")
    });
    static SVG: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)^<svg[\s\x{feff}/>]"));
    static HTML: LazyLock<Regex> =
        LazyLock::new(|| pattern(r"(?i)^[\s\x{feff}]*<(!doctype html|html[\s\x{feff}>])"));
    static JSON: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[\s\x{feff}]*[\[{]"));
    let text = std::str::from_utf8(content).ok()?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    // Control characters but tabs, line breaks and form feeds mean it is not text.
    if text
        .chars()
        .any(|c| matches!(c, '\0'..='\u{8}' | '\u{b}' | '\u{e}'..='\u{1a}'))
    {
        return None;
    }
    let detected = |media_type| Detected {
        media_type,
        content: content.into(),
        width: None,
        height: None,
    };
    let body = &text[BEFORE_SVG.find(text).map_or(0, |found| found.end())..];
    if SVG.is_match(body) {
        let svg = prdm_export::sanitize::sanitize_svg(body)?;
        let (width, height) = svg_size(&svg);
        return Some(Detected {
            media_type: "image/svg+xml",
            content: svg.into_bytes().into(),
            width,
            height,
        });
    }
    if HTML.is_match(text) {
        return Some(detected("text/html"));
    }
    let json = JSON.is_match(text) && serde_json::from_str::<serde::de::IgnoredAny>(text).is_ok();
    Some(detected(if json {
        "application/json"
    } else {
        "text/plain"
    }))
}

pub(super) fn detect(content: &[u8]) -> Result<Detected<'_>, Refused> {
    if content.is_empty() {
        return Err(Refused::Unknown);
    }
    if content.starts_with(b"%PDF-") {
        return Ok(Detected {
            media_type: "application/pdf",
            content: content.into(),
            width: None,
            height: None,
        });
    }
    if let Some(image) = raster(content) {
        return image;
    }
    if content.len() > MAX_TEXT_BYTES {
        return Err(Refused::TooLarge);
    }
    text_file(content).ok_or(Refused::Unknown)
}

/// The uploaded name, only ever shown: no directories, no control characters.
pub(super) fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let base: String = base.chars().filter(|c| !c.is_control()).collect();
    let trimmed = base.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let mut units = 0;
    let base: String = trimmed
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= MAX_NAME_UNITS
        })
        .collect();
    match base.as_str() {
        "" | "." | ".." => "archivo".into(),
        _ => base,
    }
}

/// What the path of an attached image is made of, out of its name.
pub(super) fn asset_stem(name: &str) -> String {
    let stem = name.rfind('.').map_or(name, |dot| &name[..dot]);
    let plain: String = stem
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase();
    let joined = plain
        .split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit()))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    // ASCII by now, so any byte is a boundary.
    match &joined[..joined.len().min(60)] {
        "" => "imagen".into(),
        stem => stem.into(),
    }
}
