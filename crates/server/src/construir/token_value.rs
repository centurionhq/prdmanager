//! What the value of a design token may be, per kind: the allow list of
//! `packages/contracts/src/design-token-grammar.ts`.

use std::sync::LazyLock;

use regex::Regex;

/// How deep functions may nest.
const MAX_DEPTH: i32 = 4;

#[derive(Clone, Copy)]
pub(super) enum TokenKind {
    Color,
    Typography,
    Spacing,
    Radius,
    Shadow,
}

macro_rules! patterns {
    ($($name:ident = $pattern:literal;)+) => {
        $(static $name: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new($pattern).ok());)+
    };
}

patterns! {
    NUMBER = r"^-?(?:[0-9]{1,6}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})$";
    LENGTH = r"^-?(?:[0-9]{1,6}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})(?:px|rem|em|%|vw|vh|ch)$";
    HEX = r"^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$";
    NAMED_COLOR = r"^(?i-u:transparent|currentcolor|black|white|gray|grey|silver|red|green|blue|yellow|orange|navy|purple|teal|maroon)$";
    VARIABLE = r"^var\(--[a-z][a-z0-9-]{0,63}\)$";
    FAMILY = r#"^(?:-?[A-Za-z][A-Za-z0-9-]*(?: [A-Za-z0-9-]+)*|"[A-Za-z0-9 _-]{1,60}"|'[A-Za-z0-9 _-]{1,60}')$"#;
    FUNCTION = r"^([a-z-]+)\((.*)\)$";
    COLOR_ARGUMENTS = r"^[0-9 .,%/-]{1,80}$";
    MIX_SPACE = r"^in (?:srgb|oklab|oklch|hsl)$";
    PERCENT = r"^[0-9]{1,3}(?:\.[0-9]+)?%$";
}

fn is(regex: &LazyLock<Option<Regex>>, value: &str) -> bool {
    regex.as_ref().is_some_and(|regex| regex.is_match(value))
}

/// The name and the arguments of `name(...)`.
fn call(value: &str) -> Option<(&str, &str)> {
    let found = FUNCTION.as_ref()?.captures(value)?;
    Some((found.get(1)?.as_str(), found.get(2)?.as_str()))
}

/// Splits at the top level only; `None` when the parentheses or quotes do not balance.
fn split(value: &str, separator: char) -> Option<Vec<&str>> {
    let mut parts = Vec::new();
    let (mut depth, mut quote, mut start) = (0, None, 0);
    for (at, c) in value.char_indices() {
        match quote {
            Some(open) => {
                if c == open {
                    quote = None;
                }
            }
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '(' => depth += 1,
            None if c == ')' => depth -= 1,
            None if c == separator && depth == 0 => {
                parts.push(value[start..at].trim());
                start = at + 1;
                continue;
            }
            None => {}
        }
        if !(0..=MAX_DEPTH).contains(&depth) {
            return None;
        }
    }
    if depth != 0 || quote.is_some() {
        return None;
    }
    parts.push(value[start..].trim());
    if separator == ' ' {
        parts.retain(|part| !part.is_empty());
    }
    Some(parts)
}

fn all(parts: Option<Vec<&str>>, accepts: impl Fn(&str) -> bool) -> bool {
    parts.is_some_and(|parts| !parts.is_empty() && parts.into_iter().all(accepts))
}

fn is_color(value: &str) -> bool {
    if is(&HEX, value) || is(&NAMED_COLOR, value) || is(&VARIABLE, value) {
        return true;
    }
    let Some((name, body)) = call(value) else {
        return false;
    };
    if matches!(name, "rgb" | "rgba" | "hsl" | "hsla" | "oklch" | "oklab") {
        return is(&COLOR_ARGUMENTS, body) && body.contains(|c: char| c.is_ascii_digit());
    }
    let parts = split(body, ',').unwrap_or_default();
    let [space, first, second] = parts[..] else {
        return false;
    };
    name == "color-mix"
        && is(&MIX_SPACE, space)
        && [first, second].into_iter().all(
            |entry| match split(entry, ' ').unwrap_or_default()[..] {
                [color] => is_color(color),
                [color, percent] => is_color(color) && is(&PERCENT, percent),
                _ => false,
            },
        )
}

/// A number with or without unit, a variable, or `calc`, `clamp`, `min`, `max` of them.
fn is_measure(value: &str) -> bool {
    if is(&NUMBER, value) || is(&LENGTH, value) || is(&VARIABLE, value) {
        return true;
    }
    call(value).is_some_and(|(name, body)| {
        matches!(name, "calc" | "clamp" | "min" | "max")
            && all(split(body, ','), |part| {
                all(split(part, ' '), |term| {
                    matches!(term, "-" | "+" | "*" | "/") || is_measure(term)
                })
            })
    })
}

fn is_length(value: &str) -> bool {
    value == "0" || (!is(&NUMBER, value) && is_measure(value))
}

fn is_shadow(value: &str) -> bool {
    if value == "none" || is(&VARIABLE, value) {
        return true;
    }
    all(split(value, ','), |layer| {
        let mut parts = split(layer, ' ').unwrap_or_default();
        if parts.first() == Some(&"inset") {
            parts.remove(0);
        }
        if parts.len() > 2 && parts.last().is_some_and(|last| is_color(last)) {
            parts.pop();
        }
        (2..=4).contains(&parts.len()) && parts.into_iter().all(is_length)
    })
}

pub(super) fn is_token_value(kind: TokenKind, value: &str) -> bool {
    // Printable ASCII, and nothing that could end a declaration, a rule or the style element, or start
    // an escape or a comment.
    let printable = value.bytes().all(|byte| (b' '..=b'~').contains(&byte));
    if value.is_empty()
        || value.len() > 200
        || value != value.trim()
        || !printable
        || value.contains(['{', '}', ';', '<', '>', '\\', '@', '!', '`'])
        || value.contains("/*")
        || value.contains("*/")
    {
        return false;
    }
    match kind {
        TokenKind::Color => is_color(value),
        TokenKind::Typography => {
            is_measure(value) || all(split(value, ','), |family| is(&FAMILY, family))
        }
        TokenKind::Spacing | TokenKind::Radius => all(split(value, ' '), is_length),
        TokenKind::Shadow => is_shadow(value),
    }
}
