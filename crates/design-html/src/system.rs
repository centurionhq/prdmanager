//! A design system a project owns (SDD-153): what its document may be (`design-system.ts`), what a token's
//! value may be (`design-token-grammar.ts`), its tokens as CSS (`system-tokens.ts`) and the cleaning of its
//! components (`project-systems.ts`). Tokens end up inside the CSS of the preview, so the grammar is an allow
//! list: only the forms below, never a string checked for bad parts.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::dom::{Document, ROOT};
use crate::js::{self, regex};
use crate::parse::parse_document;
use crate::sanitize::sanitize_html;
use crate::serialize::inner;

const TOKENS_PER_GROUP: usize = 100;
const VALUE_CHARS: usize = 200;
const TEXT_CHARS: usize = 20_000;
const NOTES_CHARS: usize = 5_000;
const COMPONENTS: usize = 40;
const MARKUP_CHARS: usize = 20_000;
/// How deep functions may nest.
const MAX_DEPTH: i32 = 4;

regex!(TOKEN_NAME, r"\A--[a-z][a-z0-9\-]{0,63}\z");
regex!(COMPONENT_NAME, r"\A[a-z][a-z0-9\-]{0,59}\z");
regex!(ONE_LINE, r"\A[^\p{Cc}\u{2028}\u{2029}]*\z");
regex!(
    NUMBER,
    r"\A-?(?:[0-9]{1,6}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})\z"
);
regex!(
    LENGTH,
    r"\A-?(?:[0-9]{1,6}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})(?:px|rem|em|%|vw|vh|ch)\z"
);
regex!(
    HEX,
    r"\A#(?:(?i-u:[0-9a-f]){3,4}|(?i-u:[0-9a-f]){6}|(?i-u:[0-9a-f]){8})\z"
);
regex!(
    NAMED_COLOR,
    r"\A(?i-u:transparent|currentcolor|black|white|gray|grey|silver|red|green|blue|yellow|orange|navy|purple|teal|maroon)\z"
);
regex!(VARIABLE, r"\Avar\(--[a-z][a-z0-9\-]{0,63}\)\z");
regex!(
    FAMILY,
    r#"\A(?:-?[A-Za-z][A-Za-z0-9\-]*(?: [A-Za-z0-9\-]+)*|"[A-Za-z0-9 _\-]{1,60}"|'[A-Za-z0-9 _\-]{1,60}')\z"#
);
regex!(FUNCTION, r"(?s)\A([a-z\-]+)\((.*)\)\z");
regex!(CHANNELS, r"\A[0-9\s.,%/\-]{1,80}\z");
regex!(COLOR_SPACE, r"\Ain (?:srgb|oklab|oklch|hsl)\z");
regex!(PERCENT, r"\A[0-9]{1,3}(?:\.[0-9]+)?%\z");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenKind {
    Color,
    Typography,
    Spacing,
    Radius,
    Shadow,
}

/// Splits at the top level only; `None` when the parentheses or quotes do not balance.
fn split(value: &str, separator: char) -> Option<Vec<&str>> {
    let mut parts = Vec::new();
    let (mut depth, mut quote, mut start) = (0, None, 0);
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
                parts.push(&value[start..at]);
                start = at + c.len_utf8();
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
    parts.push(&value[start..]);
    let trimmed = parts.into_iter().map(js::trim);
    Some(if separator == ' ' {
        trimmed.filter(|part| !part.is_empty()).collect()
    } else {
        trimmed.collect()
    })
}

fn all(parts: Option<Vec<&str>>, accepts: impl Fn(&str) -> bool) -> bool {
    parts.is_some_and(|parts| !parts.is_empty() && parts.into_iter().all(accepts))
}

fn is_color(value: &str) -> bool {
    if HEX.is_match(value) || NAMED_COLOR.is_match(value) || VARIABLE.is_match(value) {
        return true;
    }
    let Some(call) = FUNCTION.captures(value) else {
        return false;
    };
    let body = call.get(2).map_or("", |m| m.as_str());
    match &call[1] {
        "rgb" | "rgba" | "hsl" | "hsla" | "oklch" | "oklab" => {
            CHANNELS.is_match(body) && body.bytes().any(|b| b.is_ascii_digit())
        }
        "color-mix" => {
            let parts = split(body, ',').unwrap_or_default();
            let [space, first, second] = parts[..] else {
                return false;
            };
            COLOR_SPACE.is_match(space)
                && [first, second].into_iter().all(|entry| {
                    match split(entry, ' ').unwrap_or_default()[..] {
                        [color] => is_color(color),
                        [color, percent] => is_color(color) && PERCENT.is_match(percent),
                        _ => false,
                    }
                })
        }
        _ => false,
    }
}

/// A number with or without unit, a variable, or `calc`, `clamp`, `min`, `max` of them.
fn is_measure(value: &str) -> bool {
    if NUMBER.is_match(value) || LENGTH.is_match(value) || VARIABLE.is_match(value) {
        return true;
    }
    let Some(call) = FUNCTION.captures(value) else {
        return false;
    };
    matches!(&call[1], "calc" | "clamp" | "min" | "max")
        && all(split(call.get(2).map_or("", |m| m.as_str()), ','), |part| {
            all(split(part, ' '), |term| {
                matches!(term, "-" | "+" | "*" | "/") || is_measure(term)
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
        (2..=4).contains(&parts.len()) && parts.into_iter().all(is_length)
    })
}

#[must_use]
pub fn is_token_value(kind: TokenKind, value: &str) -> bool {
    // Printable ASCII, and nothing that could end a declaration, a rule or the style element, or start an
    // escape or a comment.
    if value.is_empty()
        || value.len() > VALUE_CHARS
        || value != js::trim(value)
        || !value.bytes().all(|b| (b' '..=b'~').contains(&b))
        || value.contains(['{', '}', ';', '<', '>', '\\', '@', '!', '`'])
        || value.contains("/*")
        || value.contains("*/")
    {
        return false;
    }
    match kind {
        TokenKind::Color => is_color(value),
        TokenKind::Typography => {
            is_measure(value) || all(split(value, ','), |family| FAMILY.is_match(family))
        }
        TokenKind::Spacing | TokenKind::Radius => all(split(value, ' '), is_length),
        TokenKind::Shadow => is_shadow(value),
    }
}

/// Custom property names to values, in the order they were written.
pub type Group = Map<String, Value>;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Colors {
    pub light: Group,
    pub dark: Group,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tokens {
    pub color: Colors,
    pub typography: Group,
    pub spacing: Group,
    pub radius: Group,
    pub shadow: Group,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Component {
    pub name: String,
    pub description: String,
    pub markup: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SystemDocument {
    pub name: String,
    pub category: String,
    pub rules: String,
    pub voice: String,
    pub image_rules: String,
    pub tokens: Tokens,
    pub components: Vec<Component>,
}

fn check_group(path: &str, group: &Group, kind: TokenKind) -> Result<(), String> {
    for (name, value) in group {
        if !TOKEN_NAME.is_match(name) {
            return Err(format!("{path}.{name}: not a token name"));
        }
        if !value.as_str().is_some_and(|v| is_token_value(kind, v)) {
            let kind = format!("{kind:?}").to_lowercase();
            return Err(format!("{path}.{name}: not a {kind} value"));
        }
    }
    if group.len() > TOKENS_PER_GROUP {
        return Err(format!("{path}: at most {TOKENS_PER_GROUP} tokens"));
    }
    Ok(())
}

fn check_text(path: &str, value: &str, max: usize, one_line: bool) -> Result<(), String> {
    if js::units(value) > max || (one_line && !ONE_LINE.is_match(value)) {
        return Err(format!("{path}: too long or not one line"));
    }
    Ok(())
}

impl Tokens {
    /// # Errors
    /// What is wrong, by the path of the part.
    pub fn validate(&self) -> Result<(), String> {
        check_group("tokens.color.light", &self.color.light, TokenKind::Color)?;
        check_group("tokens.color.dark", &self.color.dark, TokenKind::Color)?;
        check_group("tokens.typography", &self.typography, TokenKind::Typography)?;
        check_group("tokens.spacing", &self.spacing, TokenKind::Spacing)?;
        check_group("tokens.radius", &self.radius, TokenKind::Radius)?;
        check_group("tokens.shadow", &self.shadow, TokenKind::Shadow)
    }
}

impl SystemDocument {
    /// # Errors
    /// What is wrong, by the path of the part.
    pub fn validate(&self) -> Result<(), String> {
        if self.name.is_empty() {
            return Err("name: required".to_owned());
        }
        check_text("name", &self.name, 80, true)?;
        check_text("category", &self.category, 60, true)?;
        check_text("rules", &self.rules, TEXT_CHARS, false)?;
        check_text("voice", &self.voice, NOTES_CHARS, false)?;
        check_text("imageRules", &self.image_rules, NOTES_CHARS, false)?;
        self.tokens.validate()?;
        if self.components.len() > COMPONENTS {
            return Err(format!("components: at most {COMPONENTS}"));
        }
        let mut names = HashSet::new();
        for component in &self.components {
            if !COMPONENT_NAME.is_match(&component.name) || !names.insert(&component.name) {
                return Err("components: each component once, by a plain name".to_owned());
            }
            check_text("components.description", &component.description, 200, true)?;
            check_text("components.markup", &component.markup, MARKUP_CHARS, false)?;
        }
        Ok(())
    }

    /// The document as it may be stored: valid, with its components cleaned like a screen.
    ///
    /// # Errors
    /// What is wrong, by the path of the part.
    pub fn cleaned(mut self) -> Result<Self, String> {
        self.validate()?;
        for component in &mut self.components {
            component.markup = sanitize_component(&component.markup);
        }
        // Cleaning can rewrite markup into something longer than what was accepted.
        self.validate()?;
        Ok(self)
    }
}

fn child(document: &Document, at: usize, tag: &str) -> Option<usize> {
    let children = &document.nodes[at].children;
    children
        .iter()
        .copied()
        .find(|&c| document.tag(c) == Some(tag))
}

/// A component is a fragment: cleaned as a screen, then taken back out of the screen.
#[must_use]
pub fn sanitize_component(markup: &str) -> String {
    let empty = BTreeMap::new();
    let served = sanitize_html(markup, "component.html", &empty, &empty);
    let Ok(document) = parse_document(&served) else {
        return String::new();
    };
    let Some(root) = child(&document, ROOT, "html") else {
        return String::new();
    };
    let of = |tag| child(&document, root, tag).map_or_else(String::new, |at| inner(&document, at));
    js::trim(&format!("{}{}", of("head"), of("body"))).to_owned()
}

fn block(selector: &str, groups: &[&Group], out: &mut Vec<String>) {
    // As spreading the groups into one object: a name keeps its place and takes its last value.
    let mut all = Map::new();
    for group in groups {
        all.extend(group.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    if all.is_empty() {
        return;
    }
    out.push(format!("{selector} {{"));
    for (name, value) in all {
        out.push(format!("  {name}: {};", value.as_str().unwrap_or_default()));
    }
    out.push("}".to_owned());
}

/// The tokens as CSS custom properties. Validate them first: only what the grammar accepts is to be written.
#[must_use]
pub fn tokens_to_css(tokens: &Tokens) -> String {
    let Tokens {
        color,
        typography,
        spacing,
        radius,
        shadow,
    } = tokens;
    let mut lines = Vec::new();
    block(
        ":root",
        &[&color.light, typography, spacing, radius, shadow],
        &mut lines,
    );
    if !color.dark.is_empty() {
        lines.push("@media (prefers-color-scheme: dark) {".to_owned());
        block(
            r#":root:not([data-theme="light"])"#,
            &[&color.dark],
            &mut lines,
        );
        lines.push("}".to_owned());
    }
    block(r#":root[data-theme="dark"]"#, &[&color.dark], &mut lines);
    lines.push(String::new());
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_the_forms_of_the_grammar_are_token_values() {
        use TokenKind::{Color, Radius, Shadow, Spacing, Typography};
        for (kind, value) in [
            (Color, "#fff"),
            (Color, "color-mix(in srgb, var(--a) 40%, rgb(0 0 0 / 50%))"),
            (Typography, "'Inter', system-ui, sans-serif"),
            (Typography, "clamp(1rem, 2vw + 1px, 2rem)"),
            (Spacing, "0 8px"),
            (Radius, "var(--r)"),
            (Shadow, "inset 0 1px 2px #000, 0 0 0 1px red"),
        ] {
            assert!(is_token_value(kind, value), "{value}");
        }
        for (kind, value) in [
            (Color, "url(x)"),
            (Color, "red;a:b"),
            (Spacing, "8"),
            (Typography, "a, url(x)"),
            (Shadow, "1px"),
            (Color, " red"),
        ] {
            assert!(!is_token_value(kind, value), "{value}");
        }
    }

    #[test]
    fn a_document_is_validated_cleaned_and_written_as_css() {
        let document: SystemDocument = serde_json::from_value(json!({
            "name": "Uno", "category": "", "rules": "", "voice": "", "imageRules": "",
            "tokens": { "color": { "light": { "--bg": "#fff" }, "dark": { "--bg": "#000" } },
                "typography": {}, "spacing": { "--s": "4px" }, "radius": {}, "shadow": {} },
            "components": [{ "name": "b", "description": "", "markup": "<b onclick=x>a</b>" }],
        }))
        .unwrap();
        let cleaned = document.cleaned().unwrap();
        assert_eq!(cleaned.components[0].markup, "<b>a</b>");
        assert_eq!(
            tokens_to_css(&cleaned.tokens),
            ":root {\n  --bg: #fff;\n  --s: 4px;\n}\n@media (prefers-color-scheme: dark) {\n\
             :root:not([data-theme=\"light\"]) {\n  --bg: #000;\n}\n}\n\
             :root[data-theme=\"dark\"] {\n  --bg: #000;\n}\n"
        );
    }
}
