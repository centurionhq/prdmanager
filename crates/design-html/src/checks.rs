//! What the operations over a design's source refuse, and how they say it (`patch-checks.ts`).

use crate::js::{self, regex};
use crate::parse::TooComplex;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    ElementNotFound,
    AmbiguousId,
    WrongElement,
    NestedMarkup,
    InvalidValue,
    InvalidAttribute,
    RootElement,
    LastElement,
    InvalidTarget,
    InvalidReplacement,
    UnsafeSource,
    TooComplex,
}

impl Code {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Code::ElementNotFound => "element_not_found",
            Code::AmbiguousId => "ambiguous_id",
            Code::WrongElement => "wrong_element",
            Code::NestedMarkup => "nested_markup",
            Code::InvalidValue => "invalid_value",
            Code::InvalidAttribute => "invalid_attribute",
            Code::RootElement => "root_element",
            Code::LastElement => "last_element",
            Code::InvalidTarget => "invalid_target",
            Code::InvalidReplacement => "invalid_replacement",
            Code::UnsafeSource => "unsafe_source",
            Code::TooComplex => "too_complex",
        }
    }
}

/// A change that was not applied, and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PatchError {
    pub code: Code,
    pub message: String,
}

impl PatchError {
    pub(crate) fn new(code: Code, message: impl Into<String>) -> Self {
        PatchError {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for PatchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for PatchError {}

impl From<TooComplex> for PatchError {
    fn from(error: TooComplex) -> Self {
        PatchError::new(Code::TooComplex, error.to_string())
    }
}

pub(crate) fn refuse<T>(code: Code, message: impl Into<String>) -> Result<T, PatchError> {
    Err(PatchError::new(code, message))
}

regex!(
    IMAGE_DATA,
    r"\A(?i-u:data:image/(png|jpeg|gif|webp|avif|svg\+xml)[;,])"
);
regex!(
    BAD_VALUE,
    r"[;{}<>\\@\x00-\x1f]|/\*|(?i-u:url|expression|image|image-set|src)\s*\("
);
// Without its `url(`, which needs the look-ahead of the original: see `outside_url`.
regex!(PAINT_ELSEWHERE, r"\\|/\*|(?i-u:image|image-set|src)\s*\(");
regex!(URL_CALL, r#"(?i-u:url)\s*\(\s*["']?(#)?"#);

/// `url(` to anything but a fragment.
pub(crate) fn outside_url(value: &str) -> bool {
    URL_CALL.captures_iter(value).any(|c| c.get(1).is_none())
}

/// A drawing's attribute that paints from elsewhere, or could once CSS has read its escapes.
pub(crate) fn outside_paint(value: &str) -> bool {
    PAINT_ELSEWHERE.is_match(value) || outside_url(value)
}

pub(crate) fn assert_text(value: &str) -> Result<(), PatchError> {
    if value.contains('\0') {
        return refuse(
            Code::InvalidValue,
            "the text must be well-formed and without NUL characters",
        );
    }
    Ok(())
}

/// A place inside the design: a fragment, or a relative path. Images may also carry their own data.
pub(crate) fn is_url_inside(url: &str, image: bool) -> bool {
    let inside = !url.is_empty()
        && !url.chars().any(|c| c <= ' ' || c == '\\')
        && !url.starts_with('/')
        && !url.contains(':');
    inside || (image && IMAGE_DATA.is_match(url) && !url.chars().any(|c| c <= '\u{1f}'))
}

pub(crate) fn assert_url(url: &str, image: bool) -> Result<(), PatchError> {
    if is_url_inside(url, image) {
        return Ok(());
    }
    refuse(Code::InvalidValue, "it can only point inside the design")
}

/// A value that stays one declaration: nothing that ends it, opens another, or fetches.
#[must_use]
pub fn is_style_value(value: &str) -> bool {
    let mut depth = 0i64;
    let mut quote = None;
    for c in value.chars() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
            }
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '(' => depth += 1,
            None if c == ')' => depth -= 1,
            None => {}
        }
        if depth < 0 {
            break;
        }
    }
    quote.is_none() && depth == 0 && !BAD_VALUE.is_match(value)
}

pub(crate) fn assert_style_value(value: &str) -> Result<(), PatchError> {
    if is_style_value(value) {
        return Ok(());
    }
    refuse(Code::InvalidValue, "not a single CSS value")
}

/// The declarations of a `style` attribute.
pub(crate) fn declarations(style: &str) -> Result<Vec<String>, PatchError> {
    let mut found = Vec::new();
    let mut current = String::new();
    let mut depth = 0i64;
    let mut quote = None;
    for c in style.chars() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
            }
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '(' => depth += 1,
            None if c == ')' => depth -= 1,
            None if c == ';' && depth <= 0 => {
                found.push(std::mem::take(&mut current));
                continue;
            }
            None => {}
        }
        current.push(c);
    }
    // Whatever is added after an open string, function or comment would be swallowed by it.
    let open_comment = style
        .rfind("/*")
        .is_some_and(|at| !style[at + 2..].contains("*/"));
    if quote.is_some() || depth != 0 || open_comment {
        return refuse(
            Code::UnsafeSource,
            "the style it has is left open; edit the source instead",
        );
    }
    found.push(current);
    Ok(found
        .iter()
        .map(|d| js::trim(d).to_owned())
        .filter(|d| !d.is_empty())
        .collect())
}

pub(crate) fn escape_text(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub(crate) fn escape_attribute(value: &str) -> String {
    escape_text(value).replace('"', "&quot;")
}
