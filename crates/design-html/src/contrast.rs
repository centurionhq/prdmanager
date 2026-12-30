//! Contrast computed from a design's source (`contrast.ts`, SDD-142) and the colors it is computed with
//! (`@prdm/contracts`). It is not a rendering: only inline styles, rules of one simple selector and custom
//! properties of the root are followed, and only solid colors. Text whose colors depend on anything else is
//! counted as unresolved, never judged.

use std::collections::{HashMap, HashSet};

use serde::Serialize;

use crate::dom::{attribute, Document, ROOT};
use crate::js::{self, regex};
use crate::parse::parse_document;
use crate::paths::resolve_design_reference;

const MAX_ISSUES: usize = 30;
/// A stylesheet is untrusted and every element is matched against every rule: past these it is not followed.
const MAX_CSS_UNITS: usize = 200_000;
const MAX_RULES: usize = 500;
const MAX_SELECTOR_UNITS: usize = 200;
const MAX_VALUE_UNITS: usize = 1_000;
const MAX_VARIABLES: usize = 200;
const SKIPPED: [&str; 7] = [
    "head", "script", "style", "template", "title", "svg", "noscript",
];
const PROPERTIES: [&str; 6] = [
    "color",
    "background",
    "background-color",
    "background-image",
    "font-size",
    "font-weight",
];

regex!(
    SIMPLE_SELECTOR,
    r"\A(?:(?i-u:[a-z][a-z0-9\-]*)|\.[A-Za-z0-9_\-]+|#[A-Za-z0-9_\-]+|(?i-u::root))\z"
);
regex!(PART, r"[.#]?[A-Za-z_][A-Za-z0-9_\-]*");
regex!(COMBINATOR, r"[\s>+~]+");
regex!(COMMENT, r"(?s)/\*.*?(\*/|\z)");
regex!(IMPORTANT, r"(?i-u:!important)");
regex!(
    VARIABLE,
    r"var\(\s*(--[A-Za-z0-9_\-]+)\s*(?:,\s*([^()]*))?\)"
);
regex!(SIZE, r"\A([0-9.]+)(px|pt|rem|em|%)\z");
regex!(HEX, r"\A#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\z");
regex!(
    RGB,
    r"\Argba?\(\s*([0-9]{1,3})[\s,]+([0-9]{1,3})[\s,]+([0-9]{1,3})(?:\s*[,/]\s*([0-9]*\.?[0-9]+%?))?\s*\)\z"
);

/// Red, green and blue from 0 to 255.
pub type Rgb = [f64; 3];
/// [`Rgb`] and alpha from 0 to 1.
pub type Rgba = [f64; 4];

/// A color as written, if it is one this understands.
#[must_use]
pub fn parse_css_color(value: &str) -> Option<Rgba> {
    let text = js::trim(value).to_lowercase();
    let named: Option<[u8; 3]> = match text.as_str() {
        "transparent" => return Some([0.0; 4]),
        "black" => Some([0, 0, 0]),
        "white" => Some([255, 255, 255]),
        "gray" | "grey" => Some([128, 128, 128]),
        "silver" => Some([192, 192, 192]),
        "red" => Some([255, 0, 0]),
        "green" => Some([0, 128, 0]),
        "blue" => Some([0, 0, 255]),
        "yellow" => Some([255, 255, 0]),
        "orange" => Some([255, 165, 0]),
        "navy" => Some([0, 0, 128]),
        "purple" => Some([128, 0, 128]),
        "teal" => Some([0, 128, 128]),
        "maroon" => Some([128, 0, 0]),
        _ => None,
    };
    if let Some([r, g, b]) = named {
        return Some([r.into(), g.into(), b.into(), 1.0]);
    }
    if let Some(found) = HEX.captures(&text) {
        let digits = &found[1];
        let full: String = if digits.len() <= 4 {
            digits.chars().flat_map(|d| [d, d]).collect()
        } else {
            digits.to_owned()
        };
        let pair = |at: usize| {
            full.get(at..at + 2)
                .and_then(|p| u8::from_str_radix(p, 16).ok())
        };
        let alpha = pair(6).unwrap_or(255);
        return Some([
            pair(0)?.into(),
            pair(2)?.into(),
            pair(4)?.into(),
            f64::from(alpha) / 255.0,
        ]);
    }
    let found = RGB.captures(&text)?;
    let channel = |at: usize| found[at].parse::<f64>().ok().filter(|c| *c <= 255.0);
    let alpha = match found.get(4).map(|m| m.as_str()) {
        None => 1.0,
        Some(written) => match written.strip_suffix('%') {
            Some(percent) => percent.parse::<f64>().ok()? / 100.0,
            None => written.parse().ok()?,
        },
    };
    (alpha <= 1.0).then_some([channel(1)?, channel(2)?, channel(3)?, alpha])
}

/// The WCAG ratio between two solid colors.
#[must_use]
pub fn contrast_ratio(a: Rgb, b: Rgb) -> f64 {
    let luminance = |rgb: Rgb| {
        let [r, g, b] = rgb.map(|channel| {
            let c = channel / 255.0;
            if c <= 0.039_28 {
                c / 12.92
            } else {
                ((c + 0.055) / 1.055).powf(2.4)
            }
        });
        0.2126 * r + 0.7152 * g + 0.0722 * b
    };
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub path: String,
    pub element_id: Option<String>,
    pub ratio: f64,
    pub required: f64,
}

#[derive(Debug, Default, Serialize)]
pub struct Report {
    pub issues: Vec<Issue>,
    /// Pieces of text whose colors could not be worked out.
    pub unresolved: usize,
}

/// Name and value, in the order the names were first declared. `None` is a value that exists and cannot be
/// worked out.
#[derive(Clone, Default)]
struct Declared {
    order: Vec<(String, Option<String>)>,
    at: HashMap<String, usize>,
}

impl Declared {
    fn set(&mut self, name: &str, value: Option<String>) {
        if let Some(&at) = self.at.get(name) {
            self.order[at].1 = value;
        } else {
            self.at.insert(name.to_owned(), self.order.len());
            self.order.push((name.to_owned(), value));
        }
    }

    fn get(&self, name: &str) -> Option<&Option<String>> {
        self.at.get(name).map(|&at| &self.order[at].1)
    }
}

fn declarations_of(block: &str) -> Vec<(String, String)> {
    block
        .split(';')
        .filter_map(|declaration| {
            let (name, value) = declaration.split_once(':')?;
            let name = js::trim(name);
            let name = if name.starts_with("--") {
                name.to_owned()
            } else {
                name.to_lowercase()
            };
            let value = IMPORTANT.replace(value, "");
            Some((name, js::trim(&value).to_owned()))
        })
        .collect()
}

struct Rule {
    selector: String,
    /// A complex selector: what its last part matches gets an unknown value instead of this one.
    unsure: bool,
    specificity: u8,
    declarations: std::rc::Rc<Vec<(String, String)>>,
}

fn rules_of(selectors: &str, block: &str, rules: &mut Vec<Rule>) {
    let declarations: Vec<(String, String)> = declarations_of(block)
        .into_iter()
        .filter(|(name, _)| name.starts_with("--") || PROPERTIES.contains(&name.as_str()))
        .collect();
    if declarations.is_empty() {
        return;
    }
    let declarations = std::rc::Rc::new(declarations);
    let last_statement = selectors.rsplit(';').next().unwrap_or_default();
    for written in last_statement.split(',').take(MAX_RULES) {
        let selector = js::trim(written);
        if js::units(selector) > MAX_SELECTOR_UNITS {
            continue;
        }
        let unsure = !SIMPLE_SELECTOR.is_match(selector);
        let last = if unsure {
            let part = COMBINATOR.split(selector).last().unwrap_or_default();
            PART.find(part).map_or("", |m| m.as_str())
        } else {
            selector
        };
        if last.is_empty() {
            continue;
        }
        let specificity = if last.starts_with('#') {
            100
        } else if last.starts_with('.') || last == ":root" {
            10
        } else {
            1
        };
        rules.push(Rule {
            selector: last.to_owned(),
            unsure,
            specificity,
            declarations: declarations.clone(),
        });
    }
}

/// Top-level rules only: what is inside an at-rule applies on conditions this does not evaluate.
fn parse_rules(css: &str) -> Vec<Rule> {
    let text = COMMENT.replace_all(css, "");
    let mut rules = Vec::new();
    let (mut depth, mut start, mut selectors) = (0i64, 0, "");
    for (at, byte) in text.bytes().enumerate() {
        if rules.len() >= MAX_RULES {
            break;
        }
        if byte == b'{' {
            if depth == 0 {
                selectors = &text[start..at];
                start = at + 1;
            }
            depth += 1;
        } else if byte == b'}' {
            depth -= 1;
            if depth > 0 {
                continue;
            }
            let block = &text[start..at];
            start = at + 1;
            if !selectors.contains('@') {
                rules_of(selectors, block, &mut rules);
            }
        }
    }
    rules.truncate(MAX_RULES);
    rules.sort_by_key(|rule| rule.specificity);
    rules
}

fn matches(document: &Document, at: usize, selector: &str) -> bool {
    let attr = |name| attribute(document.attrs(at), name).unwrap_or_default();
    if selector == ":root" {
        document.tag(at) == Some("html")
    } else if let Some(class) = selector.strip_prefix('.') {
        attr("class").split(js::space).any(|c| c == class)
    } else if let Some(id) = selector.strip_prefix('#') {
        attr("id") == id
    } else {
        document.tag(at) == Some(selector.to_lowercase().as_str())
    }
}

fn declared(document: &Document, at: usize, rules: &[Rule]) -> Declared {
    let mut values = Declared::default();
    for rule in rules {
        if !matches(document, at, &rule.selector) {
            continue;
        }
        for (name, value) in rule.declarations.iter() {
            let unknown = rule.unsure && PROPERTIES.contains(&name.as_str());
            values.set(name, (!unknown).then(|| value.clone()));
        }
    }
    let style = attribute(document.attrs(at), "style").unwrap_or_default();
    for (name, value) in declarations_of(style) {
        values.set(&name, Some(value));
    }
    values
}

/// `None` when it cannot be worked out, or grows past what a color or a size needs.
fn resolve_variables(value: &str, variables: &Declared, depth: usize) -> Option<String> {
    let mut length = js::units(value);
    if length > MAX_VALUE_UNITS {
        return None;
    }
    if !value.contains("var(") {
        return Some(value.to_owned());
    }
    if depth > 8 {
        return None;
    }
    let mut missing = false;
    let replaced = VARIABLE.replace_all(value, |found: &regex::Captures<'_>| {
        let held = variables.get(&found[1]).and_then(Option::as_deref);
        match held.or_else(|| found.get(2).map(|m| m.as_str())) {
            Some(found) if length + js::units(found) <= MAX_VALUE_UNITS => {
                length += js::units(found);
                found.to_owned()
            }
            other => {
                length += other.map_or(0, js::units);
                missing = true;
                String::new()
            }
        }
    });
    if missing || replaced == value {
        return None;
    }
    resolve_variables(&replaced, variables, depth + 1)
}

/// The custom properties an element sees: its parent's, and a copy only when it declares its own.
fn inherit_variables(
    values: &Declared,
    inherited: &std::rc::Rc<Declared>,
) -> std::rc::Rc<Declared> {
    let own: Vec<_> = values
        .order
        .iter()
        .filter(|(name, _)| name.starts_with("--"))
        .collect();
    if own.is_empty() {
        return inherited.clone();
    }
    let mut all = Declared::default();
    for (name, value) in inherited.order.iter().chain(own).take(MAX_VARIABLES) {
        all.set(name, value.clone());
    }
    std::rc::Rc::new(all)
}

/// Only a solid color is judged: what shows through depends on what is behind it.
fn solid(value: &str) -> Option<Rgb> {
    let [r, g, b, a] = parse_css_color(value)?;
    // Alpha is exactly one for every way of writing an opaque color.
    (a >= 1.0).then_some([r, g, b])
}

#[derive(Clone)]
struct Style {
    color: Option<Rgb>,
    background: Option<Rgb>,
    size: f64,
    bold: bool,
    variables: std::rc::Rc<Declared>,
}

fn size_of(value: &str, inherited: f64) -> f64 {
    let Some(found) = SIZE.captures(js::trim(value)) else {
        return inherited;
    };
    let number: f64 = found[1].parse().unwrap_or(f64::NAN);
    number
        * match &found[2] {
            "px" => 1.0,
            "pt" => 4.0 / 3.0,
            "rem" => 16.0,
            "em" => inherited,
            _ => inherited / 100.0,
        }
}

fn heading_size(tag: &str) -> Option<f64> {
    Some(match tag {
        "h1" => 32.0,
        "h2" => 24.0,
        "h3" => 18.72,
        "h4" => 16.0,
        "h5" => 13.28,
        "h6" => 10.72,
        _ => return None,
    })
}

fn style_of(document: &Document, at: usize, parent: &Style, rules: &[Rule]) -> Style {
    let values = declared(document, at, rules);
    let variables = inherit_variables(&values, &parent.variables);
    // Not declared, declared and unknown, or what it is.
    let read = |name: &str| -> Option<Option<String>> {
        let value = values.get(name)?.as_deref();
        Some(value.and_then(|value| resolve_variables(value, &variables, 0)))
    };
    let color = match read("color") {
        None => parent.color,
        Some(Some(value)) if value == "inherit" => parent.color,
        Some(value) => value.as_deref().and_then(solid),
    };
    let background = if values.get("background-color").is_some() {
        read("background-color")
    } else {
        read("background")
    };
    let painted = read("background-image").is_some_and(|image| image.as_deref() != Some("none"));
    let background = if painted {
        None
    } else {
        match background {
            None => parent.background,
            Some(Some(value)) if ["transparent", "none", "inherit"].contains(&value.as_str()) => {
                parent.background
            }
            Some(value) => value.as_deref().and_then(solid),
        }
    };
    let tag = document.tag(at).unwrap_or_default();
    let size = match read("font-size").flatten().filter(|s| !s.is_empty()) {
        Some(size) => size_of(&size, parent.size),
        None => heading_size(tag).unwrap_or(parent.size),
    };
    let bold = match read("font-weight").flatten().filter(|w| !w.is_empty()) {
        Some(weight) => {
            weight == "bold" || js::trim(&weight).parse::<f64>().is_ok_and(|w| w >= 700.0)
        }
        None => parent.bold || heading_size(tag).is_some() || tag == "b" || tag == "strong",
    };
    Style {
        color,
        background,
        size,
        bold,
        variables,
    }
}

fn text_of(document: &Document, at: usize) -> String {
    let children = &document.nodes[at].children;
    children.iter().filter_map(|&c| document.text(c)).collect()
}

/// The screen's stylesheets as written, each linked file once.
fn collect_css(path: &str, document: &Document, files: &HashMap<&str, &str>) -> String {
    let mut sheets: Vec<String> = Vec::new();
    let mut linked = HashSet::new();
    let mut pending: Vec<usize> = document.nodes[ROOT]
        .children
        .iter()
        .rev()
        .copied()
        .collect();
    while let Some(at) = pending.pop() {
        let attr = |name| attribute(document.attrs(at), name).unwrap_or_default();
        match document.tag(at) {
            None => {}
            Some("style") => sheets.push(text_of(document, at)),
            Some("link") if attr("rel").to_lowercase() == "stylesheet" => {
                let target = resolve_design_reference(path, attr("href")).unwrap_or_default();
                if !linked.contains(&target) {
                    let sheet = files.get(target.as_str()).copied().unwrap_or_default();
                    sheets.push(sheet.to_owned());
                    linked.insert(target);
                }
            }
            Some(_) => pending.extend(document.nodes[at].children.iter().rev()),
        }
    }
    sheets.join("\n")
}

fn judge(path: &str, document: &Document, at: usize, style: &Style, report: &mut Report) {
    if js::trim(&text_of(document, at)).is_empty() {
        return;
    }
    let (Some(color), Some(background)) = (style.color, style.background) else {
        report.unresolved += 1;
        return;
    };
    let large = style.size >= 24.0 || (style.bold && style.size >= 18.66);
    let required = if large { 3.0 } else { 4.5 };
    let ratio = contrast_ratio(color, background);
    if ratio < required && report.issues.len() < MAX_ISSUES {
        report.issues.push(Issue {
            path: path.to_owned(),
            element_id: attribute(document.attrs(at), "data-cn-id")
                .filter(|id| !id.is_empty())
                .map(str::to_owned),
            ratio: (ratio * 100.0).round() / 100.0,
            required,
        });
    }
}

/// The text of the screens of a design, as `(path, content)`, that is hard to read.
#[must_use]
pub fn check_contrast(sources: &[(&str, &str)]) -> Report {
    let files: HashMap<&str, &str> = sources.iter().copied().collect();
    let mut report = Report::default();
    for &(path, content) in sources.iter().filter(|(path, _)| path.ends_with(".html")) {
        let Ok(document) = parse_document(content) else {
            report.unresolved += 1;
            continue;
        };
        let css = collect_css(path, &document, &files);
        // Part of a cascade can say the opposite of the whole: what is too large to follow is not judged at all.
        if js::units(&css) > MAX_CSS_UNITS {
            report.unresolved += 1;
            continue;
        }
        let rules = parse_rules(&css);
        let start = Style {
            color: Some([0.0; 3]),
            background: Some([255.0; 3]),
            size: 16.0,
            bold: false,
            variables: std::rc::Rc::default(),
        };
        let children = |at: usize| document.nodes[at].children.iter().rev();
        let mut pending: Vec<(usize, std::rc::Rc<Style>)> = {
            let start = std::rc::Rc::new(start);
            children(ROOT).map(|&at| (at, start.clone())).collect()
        };
        while let Some((at, parent)) = pending.pop() {
            let Some(tag) = document.tag(at) else {
                continue;
            };
            if SKIPPED.contains(&tag) {
                continue;
            }
            let style = std::rc::Rc::new(style_of(&document, at, &parent, &rules));
            judge(path, &document, at, &style, &mut report);
            pending.extend(children(at).map(|&child| (child, style.clone())));
        }
    }
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_that_is_hard_to_read_is_told_and_what_cannot_be_known_is_counted() {
        let screen = r#"<html><head><style>:root { --ink: #999 } .low { color: var(--ink) }
            div p { color: red }</style></head><body>
            <span class="low" data-cn-id="a">claro</span><h1 style="color:#888">grande</h1>
            <div><p>?</p></div></body></html>"#;
        let report = check_contrast(&[("index.html", screen)]);
        assert_eq!(report.unresolved, 1);
        let found: Vec<_> = report
            .issues
            .iter()
            .map(|i| (i.element_id.as_deref(), i.ratio, i.required))
            .collect();
        assert_eq!(found, [(Some("a"), 2.85, 4.5)]);
    }
}
