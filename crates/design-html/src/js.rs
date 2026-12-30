//! What JavaScript does with strings and patterns, where Rust's differs.

use regex::Regex;

/// JavaScript's `\s`: Rust's has U+0085 and not U+FEFF.
const SPACE: &str =
    r"[\t-\r \u{a0}\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}]";

pub(crate) fn space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub(crate) fn trim(value: &str) -> &str {
    value.trim_matches(space)
}

/// A pattern whose `\s` means what it means in JavaScript, inside a class or out of it.
pub(crate) fn pattern(source: &str) -> Regex {
    Regex::new(&source.replace(r"\s", SPACE)).expect("a valid pattern")
}

macro_rules! regex {
    ($vis:vis $name:ident, $pattern:expr) => {
        $vis static $name: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| $crate::js::pattern($pattern));
    };
}
pub(crate) use regex;

/// `String#length`.
pub(crate) fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `String#slice(0, max)`, without ever halving a character.
pub(crate) fn head(value: &str, max: usize) -> &str {
    let mut used = 0;
    for (at, c) in value.char_indices() {
        used += c.len_utf16();
        if used > max {
            return &value[..at];
        }
    }
    value
}

/// `replace(/\s+/g, ' ')`.
pub(crate) fn collapse(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut blank = false;
    for c in value.chars() {
        if space(c) {
            if !blank {
                out.push(' ');
            }
            blank = true;
        } else {
            out.push(c);
            blank = false;
        }
    }
    out
}
