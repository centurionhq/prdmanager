//! The tokens of a design system: port of `designTokensSchema`, `design-token-grammar.ts` and the two
//! writers (`token-export.ts`, `system-tokens.ts`). They end up inside CSS, so a value is held to an allow
//! list and a [`DesignTokens`] cannot exist with any other.

use std::fmt::Write as _;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

const MAX_PER_GROUP: usize = 100;
/// How deep functions may nest.
const MAX_DEPTH: i32 = 4;

/// `name → value`, in the order they were written.
type Group = Map<String, Value>;
type Rule = fn(&str) -> bool;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Colors {
    light: Group,
    dark: Group,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Groups {
    color: Colors,
    typography: Group,
    spacing: Group,
    radius: Group,
    shadow: Group,
}

/// Validated tokens.
#[derive(Debug, Clone)]
pub struct DesignTokens(Groups);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidTokens;

impl std::fmt::Display for InvalidTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("invalid design tokens")
    }
}

impl std::error::Error for InvalidTokens {}

macro_rules! patterns {
    ($($name:ident = $pattern:expr;)*) => {
        $(static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).expect("a constant pattern"));)*
    };
}

patterns! {
    NAME = r"^--[a-z][a-z0-9-]{0,63}$";
    NUMBER = r"^-?(?:[0-9]{1,6}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})$";
    LENGTH = r"^-?(?:[0-9]{1,6}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})(?:px|rem|em|%|vw|vh|ch)$";
    HEX = r"(?i)^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$";
    NAMED = r"(?i)^(?:transparent|currentcolor|black|white|gray|grey|silver|red|green|blue|yellow|orange|navy|purple|teal|maroon)$";
    VARIABLE = r"^var\(--[a-z][a-z0-9-]{0,63}\)$";
    FAMILY = r#"^(?:-?[A-Za-z][A-Za-z0-9-]*(?: [A-Za-z0-9-]+)*|"[A-Za-z0-9 _-]{1,60}"|'[A-Za-z0-9 _-]{1,60}')$"#;
    FUNCTION = r"^([a-z-]+)\(((?s).*)\)$";
    CHANNELS = r"^[0-9 .,%/-]{1,80}$";
    SPACE = r"^in (?:srgb|oklab|oklch|hsl)$";
    PERCENT = r"^[0-9]{1,3}(?:\.[0-9]+)?%$";
}

/// Splits at the top level only; `None` when the parentheses or quotes do not balance.
fn split(value: &str, separator: char) -> Option<Vec<&str>> {
    let (mut parts, mut depth, mut quote, mut from) = (Vec::new(), 0, None, 0);
    for (at, c) in value.char_indices() {
        match (quote, c) {
            (Some(open), _) => {
                if c == open {
                    quote = None;
                }
            }
            (None, '"' | '\'') => quote = Some(c),
            (None, '(') => depth += 1,
            (None, ')') => depth -= 1,
            (None, _) if c == separator && depth == 0 => {
                parts.push(value[from..at].trim());
                from = at + 1;
                continue;
            }
            _ => {}
        }
        if !(0..=MAX_DEPTH).contains(&depth) {
            return None;
        }
    }
    if depth != 0 || quote.is_some() {
        return None;
    }
    parts.push(value[from..].trim());
    if separator == ' ' {
        parts.retain(|part| !part.is_empty());
    }
    Some(parts)
}

fn all(parts: Option<Vec<&str>>, accepts: impl Fn(&str) -> bool) -> bool {
    parts.is_some_and(|parts| !parts.is_empty() && parts.iter().all(|part| accepts(part)))
}

fn call(value: &str) -> Option<(&str, &str)> {
    let found = FUNCTION.captures(value)?;
    Some((found.get(1)?.as_str(), found.get(2)?.as_str()))
}

fn is_color(value: &str) -> bool {
    if HEX.is_match(value) || NAMED.is_match(value) || VARIABLE.is_match(value) {
        return true;
    }
    let Some((name, body)) = call(value) else {
        return false;
    };
    if ["rgb", "rgba", "hsl", "hsla", "oklch", "oklab"].contains(&name) {
        return CHANNELS.is_match(body) && body.bytes().any(|b| b.is_ascii_digit());
    }
    if name != "color-mix" {
        return false;
    }
    let parts = split(body, ',').unwrap_or_default();
    let [space, first, second] = parts[..] else {
        return false;
    };
    SPACE.is_match(space)
        && [first, second]
            .iter()
            .all(|entry| match split(entry, ' ').unwrap_or_default()[..] {
                [color] => is_color(color),
                [color, percent] => is_color(color) && PERCENT.is_match(percent),
                _ => false,
            })
}

/// A number with or without unit, a variable, or `calc`, `clamp`, `min`, `max` of them.
fn is_measure(value: &str) -> bool {
    if NUMBER.is_match(value) || LENGTH.is_match(value) || VARIABLE.is_match(value) {
        return true;
    }
    let Some((name, body)) = call(value) else {
        return false;
    };
    ["calc", "clamp", "min", "max"].contains(&name)
        && all(split(body, ','), |part| {
            all(split(part, ' '), |term| {
                ["-", "+", "*", "/"].contains(&term) || is_measure(term)
            })
        })
}

fn is_length(value: &str) -> bool {
    value == "0" || (!NUMBER.is_match(value) && is_measure(value))
}

fn is_shadow(value: &str) -> bool {
    if value == "none" || VARIABLE.is_match(value) {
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
        (2..=4).contains(&parts.len()) && parts.iter().all(|part| is_length(part))
    })
}

fn is_typography(value: &str) -> bool {
    is_measure(value) || all(split(value, ','), |family| FAMILY.is_match(family))
}

fn is_spacing(value: &str) -> bool {
    all(split(value, ' '), is_length)
}

fn is_value(value: &str, accepts: fn(&str) -> bool) -> bool {
    // Printable ASCII, and nothing that could end a declaration, a rule or the style element, or start an
    // escape or a comment.
    !value.is_empty()
        && value.len() <= 200
        && value == value.trim()
        && value.bytes().all(|b| (b' '..=b'~').contains(&b))
        && !value.contains(['{', '}', ';', '<', '>', '\\', '@', '!', '`'])
        && !value.contains("/*")
        && !value.contains("*/")
        && accepts(value)
}

impl Groups {
    fn all(&self) -> [(&Group, Rule); 6] {
        [
            (&self.color.light, is_color),
            (&self.color.dark, is_color),
            (&self.typography, is_typography),
            (&self.spacing, is_spacing),
            (&self.radius, is_spacing),
            (&self.shadow, is_shadow),
        ]
    }
}

fn block<'a>(selector: &str, entries: impl Iterator<Item = (&'a String, &'a Value)>) -> String {
    let lines = entries.fold(String::new(), |mut lines, (name, value)| {
        let _ = writeln!(lines, "  {name}: {};", value.as_str().unwrap_or_default());
        lines
    });
    if lines.is_empty() {
        lines
    } else {
        format!("{selector} {{\n{lines}}}\n")
    }
}

impl DesignTokens {
    /// # Errors
    /// [`InvalidTokens`] for any other shape, name or value than the schema's.
    pub fn parse(json: &str) -> Result<Self, InvalidTokens> {
        let groups: Groups = serde_json::from_str(json).map_err(|_| InvalidTokens)?;
        let valid = groups.all().iter().all(|(group, accepts)| {
            group.len() <= MAX_PER_GROUP
                && group.iter().all(|(name, value)| {
                    NAME.is_match(name) && value.as_str().is_some_and(|v| is_value(v, *accepts))
                })
        });
        valid.then_some(Self(groups)).ok_or(InvalidTokens)
    }

    /// The tokens as CSS custom properties.
    #[must_use]
    pub fn to_css(&self) -> String {
        let Groups {
            color,
            typography,
            spacing,
            radius,
            shadow,
        } = &self.0;
        let mut css = block(
            ":root",
            color
                .light
                .iter()
                .chain(typography)
                .chain(spacing)
                .chain(radius)
                .chain(shadow),
        );
        let dark = block(":root:not([data-theme=\"light\"])", color.dark.iter());
        if !dark.is_empty() {
            let _ = write!(css, "@media (prefers-color-scheme: dark) {{\n{dark}}}\n");
        }
        css.push_str(&block(":root[data-theme=\"dark\"]", color.dark.iter()));
        css
    }

    /// The file another project imports.
    ///
    /// # Panics
    /// Never: a structure of strings always serializes.
    #[must_use]
    pub fn to_json(&self) -> String {
        #[derive(Serialize)]
        struct File<'a> {
            format: &'a str,
            version: u8,
            tokens: &'a Groups,
        }
        let file = File {
            format: "centurion.design-tokens",
            version: 1,
            tokens: &self.0,
        };
        let json = serde_json::to_string_pretty(&file).expect("strings serialize");
        format!("{json}\n")
    }
}
