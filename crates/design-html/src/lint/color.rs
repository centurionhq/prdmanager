//! The colors written in a piece of CSS, normalized.

use crate::js::{self, regex};

// Without the look-ahead of the original, which `literals` does by hand.
regex!(
    COLOR,
    r"#(?i-u:[0-9a-f]{3,8})|(?-u:\b)(?i-u:rgba?|hsla?)\([^()]{0,80}\)"
);
regex!(URL, r"(?i-u:url)\([^()]{0,500}\)");

pub(super) struct Color {
    /// `r,g,b`, without alpha, so a translucent shade of a color is that color.
    pub rgb: String,
    pub opaque: bool,
}

/// `parseFloat`: the number the text starts with.
pub(super) fn parse_float(value: &str) -> f64 {
    let value = value.trim_start_matches(js::space);
    let bytes = value.as_bytes();
    let digits = |mut at: usize| {
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        at
    };
    let sign = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    if value[sign..].starts_with("Infinity") {
        return if bytes.first() == Some(&b'-') {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
    }
    let mut end = digits(sign);
    if bytes.get(end) == Some(&b'.') {
        end = digits(end + 1);
    }
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let from = end + 1 + usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        if digits(from) > from {
            end = digits(from);
        }
    }
    value[..end].parse().unwrap_or(f64::NAN)
}

fn channel(value: &str, scale: f64) -> f64 {
    if value.ends_with('%') {
        parse_float(value) * scale / 100.0
    } else {
        parse_float(value)
    }
}

/// `Math.round`, written as JavaScript writes it.
fn rounded(value: f64) -> String {
    let rounded = (value + 0.5).floor() + 0.0;
    format!("{rounded}")
}

fn hsl_to_rgb(hue: f64, saturation: f64, lightness: f64) -> [f64; 3] {
    let a = saturation * lightness.min(1.0 - lightness);
    [0.0, 8.0, 4.0].map(|n| {
        let k = (n + hue / 30.0) % 12.0;
        let least = [k - 3.0, 9.0 - k, 1.0]
            .into_iter()
            .fold(f64::INFINITY, |least: f64, v| {
                if v.is_nan() || least.is_nan() {
                    f64::NAN
                } else {
                    least.min(v)
                }
            });
        let bounded = if least.is_nan() {
            f64::NAN
        } else {
            least.max(-1.0)
        };
        255.0 * (lightness - a * bounded)
    })
}

pub(super) fn parse_color(literal: &str) -> Option<Color> {
    if let Some(hex) = literal.strip_prefix('#') {
        let full: String = if hex.len() <= 4 {
            hex.chars().flat_map(|d| [d, d]).collect()
        } else {
            hex.to_owned()
        };
        let part = |at: usize| u8::from_str_radix(full.get(at..at + 2)?, 16).ok();
        return Some(Color {
            rgb: format!("{},{},{}", part(0)?, part(2)?, part(4)?),
            opaque: full.len() == 6 || full[6..].eq_ignore_ascii_case("ff"),
        });
    }
    let inside = literal.get(literal.find('(')? + 1..literal.len() - 1)?;
    let parts: Vec<&str> = inside
        .split(|c| js::space(c) || c == ',' || c == '/')
        .filter(|p| !p.is_empty())
        .collect();
    if parts.len() < 3 {
        return None;
    }
    let rgb = if literal
        .get(..3)
        .is_some_and(|p| p.eq_ignore_ascii_case("hsl"))
    {
        hsl_to_rgb(
            parse_float(parts[0]),
            parse_float(parts[1]) / 100.0,
            parse_float(parts[2]) / 100.0,
        )
    } else {
        [0, 1, 2].map(|at| channel(parts[at], 255.0))
    };
    if rgb.iter().any(|v| v.is_nan()) {
        return None;
    }
    Some(Color {
        rgb: rgb.map(rounded).join(","),
        opaque: parts.get(3).is_none_or(|a| channel(a, 1.0) >= 1.0),
    })
}

pub(super) fn literals(text: &str) -> Vec<String> {
    let text = URL.replace_all(text, "");
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(color) = COLOR.find_at(&text, from) {
        let written = color.as_str();
        let follows = text[color.end()..]
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        // A hex color is 3, 4, 6 or 8 digits with nothing of a name after them.
        if written.starts_with('#') && (![4, 5, 7, 9].contains(&written.len()) || follows) {
            from = color.start() + 1;
            continue;
        }
        found.push(written.to_owned());
        from = color.end();
    }
    found
}

/// Every color written in a piece of CSS, normalized.
#[must_use]
pub fn colors_in(css: &str) -> Vec<String> {
    // By a set: a sheet can hold a hundred thousand different colors.
    let mut seen = std::collections::HashSet::new();
    literals(css)
        .iter()
        .filter_map(|l| parse_color(l))
        .map(|color| color.rgb)
        .filter(|rgb| seen.insert(rgb.clone()))
        .collect()
}
