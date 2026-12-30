//! The rules of a screen's CSS, as the linter reads them: without a CSS parser, in linear passes.

use crate::js::{self, regex};

#[derive(Clone)]
pub(super) struct Declaration {
    pub property: String,
    pub value: String,
    /// A custom property declared for the whole document: the one place a color is written out.
    pub is_token: bool,
}

pub(super) struct Rule {
    pub selector: String,
    pub declarations: Vec<Declaration>,
}

impl Rule {
    pub(super) fn written(&self, declaration: &Declaration) -> String {
        format!(
            "{} {{ {}: {} }}",
            self.selector, declaration.property, declaration.value
        )
    }
}

regex!(
    GLOBAL_SELECTOR,
    r"\A(?::root|html)?(?:\[data-[A-Za-z0-9_-]{1,40}(?:=[^\]]{0,40})?\])?\z"
);
regex!(
    INLINE_STYLE,
    r#"\s(?i-u:style)\s*=\s*(?:"([^"]*)"|'([^']*)')"#
);

/// Removes `open … close` blocks, an unterminated one to the end, as a browser does with comments.
pub(super) fn without(text: &str, open: &str, close: &str) -> String {
    let mut kept = String::new();
    let mut from = 0;
    while let Some(start) = text[from..].find(open).map(|at| at + from) {
        kept.push_str(&text[from..start]);
        let inside = start + open.len();
        match text[inside..].find(close) {
            Some(end) => from = inside + end + close.len(),
            None => return kept,
        }
    }
    kept.push_str(&text[from..]);
    kept
}

fn is_global(selector: &str) -> bool {
    js::units(selector) < 200
        && selector.split(',').all(|part| {
            let part = js::trim(part);
            !part.is_empty() && GLOBAL_SELECTOR.is_match(part)
        })
}

fn declarations_of(body: &str, global: bool) -> Vec<Declaration> {
    body.split(';')
        .filter_map(|raw| {
            let (property, value) = raw.split_once(':')?;
            let property = js::trim(property).to_lowercase();
            let value = js::trim(value).to_owned();
            if property.is_empty() || value.is_empty() {
                return None;
            }
            let is_token = global && property.starts_with("--");
            Some(Declaration {
                property,
                value,
                is_token,
            })
        })
        .collect()
}

pub(super) fn rules_of(css: &str) -> Vec<Rule> {
    let css = without(css, "/*", "*/");
    // Text and braces, alternating: `text ( brace text )*`.
    let mut parts = Vec::new();
    let mut from = 0;
    for (at, brace) in css.match_indices(['{', '}']) {
        parts.push(&css[from..at]);
        parts.push(brace);
        from = at + 1;
    }
    parts.push(&css[from..]);
    let mut rules = Vec::new();
    for at in (1..parts.len()).step_by(2) {
        if parts[at] != "{" || parts.get(at + 2) != Some(&"}") {
            continue;
        }
        let before = parts[at - 1];
        let selector = js::trim(before.rsplit(';').next().unwrap_or(before)).to_owned();
        let declarations = declarations_of(parts[at + 1], is_global(&selector));
        rules.push(Rule {
            selector,
            declarations,
        });
    }
    rules
}

pub(super) fn style_blocks(html: &str) -> Vec<&str> {
    // ASCII only, so that offsets stay those of `html`.
    let lower = html.to_ascii_lowercase();
    let mut blocks = Vec::new();
    let mut from = 0;
    while let Some(start) = lower[from..].find("<style").map(|at| at + from) {
        let Some(open) = lower[start..].find('>').map(|at| at + start) else {
            break;
        };
        let end = lower[open..].find("</style").map(|at| at + open);
        blocks.push(&html[open + 1..end.unwrap_or(html.len())]);
        let Some(end) = end else { break };
        from = end;
    }
    blocks
}

pub(super) fn inline_rules(html: &str) -> Vec<Rule> {
    INLINE_STYLE
        .captures_iter(html)
        .map(|found| {
            let body = found.get(1).or(found.get(2)).map_or("", |m| m.as_str());
            Rule {
                selector: "[style]".to_owned(),
                declarations: declarations_of(body, false),
            }
        })
        .collect()
}
