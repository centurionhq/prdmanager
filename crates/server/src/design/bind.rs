//! Writes live data into a served screen (`connectors/bind.ts`, SDD-156). The page is already
//! sanitized; a value only ever becomes a text node or the value of an attribute that holds no address,
//! style or script, and the serializer escapes both. What cannot be resolved says so: the sample the
//! design was drawn with is not left to pass for a number.

use std::{collections::HashMap, sync::LazyLock};

use prdm_design_html::{
    dom::{Attr, Data, Document, Node, ROOT},
    parse::parse_document,
    serialize,
};
use regex::Regex;
use serde_json::Value;

use super::requests;
use crate::rules::frontmatter_js;

const ATTRIBUTE: &str = "data-cn-bind";
/// `data-cn-bind-<attribute>` replaces that attribute.
const BOUND: [&str; 7] = [
    "title",
    "aria-label",
    "alt",
    "value",
    "max",
    "min",
    "datetime",
];
/// Their text is written out unescaped: never bound.
const UNESCAPED: [&str; 9] = [
    "style",
    "script",
    "noscript",
    "iframe",
    "xmp",
    "plaintext",
    "noembed",
    "noframes",
    "template",
];
const NO_DATA: &str = "Sin dato";
const MAX_BINDINGS: usize = 200;
const MAX_SOURCES: usize = 10;
const MAX_VALUE: usize = 200;

static BINDING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\A[a-z][a-z0-9-]{0,39}:(?:[A-Za-z_][A-Za-z0-9_]{0,63}|[0-9]{1,4})(?:\.(?:[A-Za-z_][A-Za-z0-9_]{0,63}|[0-9]{1,4})){0,5}\z",
    )
    .expect("the pattern of a binding holds")
});

/// The source and field of a binding `source:field.path`.
fn parsed(text: &str) -> Option<(&str, &str)> {
    let text = requests::trimmed(text);
    if text.encode_utf16().count() > 200 {
        return None;
    }
    let (source, field) = text.split_once(':')?;
    let forbidden = |name| matches!(name, "__proto__" | "prototype" | "constructor");
    (BINDING.is_match(text) && !field.split('.').any(forbidden)).then_some((source, field))
}

fn target(name: &str) -> Option<&str> {
    name.strip_prefix(ATTRIBUTE)?
        .strip_prefix('-')
        .filter(|rest| BOUND.contains(rest))
}

/// Every element, in the order it is written, without what templates hold.
fn walk(document: &mut Document, mut visit: impl FnMut(&mut Document, usize)) {
    let mut stack: Vec<usize> = document.nodes[ROOT]
        .children
        .iter()
        .rev()
        .copied()
        .collect();
    while let Some(at) = stack.pop() {
        if document.tag(at).is_none() {
            continue;
        }
        visit(document, at);
        stack.extend(document.nodes[at].children.iter().rev());
    }
}

/// Adds the sources `html` binds, in the order they are written, at most ten of one page. `None` is a
/// page too complex to read.
pub(crate) fn sources(html: &str, into: &mut Vec<String>) -> Option<()> {
    if !html.contains(ATTRIBUTE) {
        return Some(());
    }
    let mut document = parse_document(html).ok()?;
    let mut found: Vec<String> = Vec::new();
    walk(&mut document, |document, at| {
        for attr in document.attrs(at) {
            if attr.name != ATTRIBUTE && target(&attr.name).is_none() {
                continue;
            }
            if let Some((source, _)) = parsed(&attr.value) {
                if found.len() < MAX_SOURCES && !found.iter().any(|known| known == source) {
                    found.push(source.to_owned());
                }
            }
        }
    });
    for source in found {
        if !into.contains(&source) {
            into.push(source);
        }
    }
    Some(())
}

fn member<'a>(value: &'a Value, name: &str) -> Option<std::borrow::Cow<'a, Value>> {
    use std::borrow::Cow;
    match value {
        Value::Object(entries) => entries.get(name).map(Cow::Borrowed),
        Value::Array(items) if name == "length" => Some(Cow::Owned(items.len().into())),
        Value::Array(items) => name
            .parse::<usize>()
            .ok()
            .filter(|at| at.to_string() == name)
            .and_then(|at| items.get(at))
            .map(Cow::Borrowed),
        _ => None,
    }
}

fn lookup(text: &str, data: &HashMap<String, Value>) -> String {
    let found = parsed(text).and_then(|(source, field)| {
        let mut value = std::borrow::Cow::Borrowed(data.get(source)?);
        for name in field.split('.') {
            value = std::borrow::Cow::Owned(member(&value, name)?.into_owned());
        }
        match value.as_ref() {
            Value::String(text) => Some(text.clone()),
            Value::Bool(value) => Some(value.to_string()),
            Value::Number(value) => value.as_f64().map(frontmatter_js::number),
            _ => None,
        }
    });
    let Some(found) = found else {
        return NO_DATA.to_owned();
    };
    let mut units = 0;
    found
        .chars()
        .filter(|c| !matches!(c, '\0'..='\u{8}' | '\u{b}'..='\u{1f}' | '\u{7f}'..='\u{9f}'))
        .take_while(|c| {
            units += c.len_utf16();
            units <= MAX_VALUE
        })
        .collect()
}

/// `html` with what `data` (source to what it answered) says written in. `None` is a page too complex
/// to read.
pub(crate) fn bind(html: &str, data: &HashMap<String, Value>) -> Option<String> {
    if !html.contains(ATTRIBUTE) {
        return Some(html.to_owned());
    }
    let mut document = parse_document(html).ok()?;
    let mut bindings = 0;
    let mut resolve = |text: &str| {
        bindings += 1;
        if bindings > MAX_BINDINGS {
            NO_DATA.to_owned()
        } else {
            lookup(text, data)
        }
    };
    walk(&mut document, |document, at| {
        let text = document.nodes.len();
        let Data::Element { name, attrs, .. } = &mut document.nodes[at].data else {
            return;
        };
        for attr in attrs.clone() {
            let Some(target) = target(&attr.name) else {
                continue;
            };
            attrs.retain(|known| known.name != target);
            attrs.push(Attr {
                prefix: None,
                name: target.to_owned(),
                value: resolve(&attr.value),
            });
        }
        let bound = attrs.iter().find(|attr| attr.name == ATTRIBUTE);
        let Some(bound) = bound.filter(|_| !UNESCAPED.contains(&&*name.local)) else {
            return;
        };
        let value = resolve(&bound.value);
        document.nodes[at].children = vec![text];
        document.nodes.push(Node {
            data: Data::Text(value),
            parent: Some(at),
            children: Vec::new(),
            loc: None,
        });
    });
    Some(serialize::inner(&document, ROOT))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_are_written_as_text_and_what_is_missing_says_so() {
        let data = HashMap::from([(
            "ventas".to_owned(),
            serde_json::json!({ "total": 3.0, "nombre": "<b>", "lista": [1, 2] }),
        )]);
        let html = "<!DOCTYPE html><html><head></head><body><p data-cn-bind=\"ventas:total\">9</p>\
            <i data-cn-bind=\"ventas:nombre\" data-cn-bind-title=\"ventas:lista.length\">x</i>\
            <s data-cn-bind=\"ventas:otra\"><b data-cn-bind=\"ventas:total\">y</b></s></body></html>";
        let written = bind(html, &data).unwrap();
        assert!(written.starts_with("<!DOCTYPE html>"), "{written}");
        assert!(written.contains(">3</p>"), "{written}");
        assert!(written.contains("title=\"2\">&lt;b&gt;</i>"), "{written}");
        assert!(written.contains(">Sin dato</s>"), "{written}");
        let mut found = Vec::new();
        let html = r#"<p data-cn-bind="ventas:total.a">x</p><i data-cn-bind-title="proyecto:nombre"></i>
            <i data-cn-bind="x:__proto__"></i><i data-cn-bind-href="y:z"></i>"#;
        sources(html, &mut found).unwrap();
        assert_eq!(found, ["ventas", "proyecto"]);
    }
}
