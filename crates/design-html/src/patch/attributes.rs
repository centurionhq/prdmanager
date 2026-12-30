//! The operations that write a start tag again.

use serde_json::{Map, Value};

use super::{Edit, Screen};
use crate::checks::{
    assert_style_value, assert_text, assert_url, declarations, escape_attribute, outside_paint,
    outside_url, refuse, Code, PatchError,
};
use crate::dom::{attribute, Attr, Data, SVG};
use crate::ids::{name_end, SourceElement};
use crate::js::{self, regex};

/// These are set by their own operations, run code, fetch, or are Centurion's own.
const FORBIDDEN_NAMES: &str =
    "href src srcset srcdoc style action formaction nonce http-equiv is ping poster background data";

regex!(ATTRIBUTE_NAME, r"\A[A-Za-z][A-Za-z0-9-]*\z");
regex!(PROPERTY_NAME, r"\A(--[A-Za-z0-9_-]+|-?[a-z][a-z-]*)\z");
// Elsewhere than in a drawing a backslash is fine unless it could spell a `url(`.
regex!(ESCAPED, r"\\[0-9a-fA-F]");

fn forbidden(name: &str) -> bool {
    let name = name.to_lowercase();
    name.starts_with("on")
        || name.starts_with("data-cn-")
        || name.starts_with("xmlns")
        || crate::sanitize::has(FORBIDDEN_NAMES, &name)
}

fn property_of(declaration: &str) -> String {
    let name = js::trim(declaration.split(':').next().unwrap_or(""));
    if name.starts_with("--") {
        name.to_owned()
    } else {
        name.to_lowercase()
    }
}

fn restyle(style: &str, changes: &Map<String, Value>) -> Result<String, PatchError> {
    let mut result = declarations(style)?;
    for (name, value) in changes {
        if !PROPERTY_NAME.is_match(name) {
            return refuse(
                Code::InvalidValue,
                format!("\"{name}\" is not a CSS property"),
            );
        }
        let Some(value) = value.as_str() else {
            return refuse(Code::InvalidValue, "not a single CSS value");
        };
        assert_style_value(value)?;
        let at = result.iter().position(|d| &property_of(d) == name);
        result.retain(|d| &property_of(d) != name);
        let value = js::trim(value);
        if !value.is_empty() {
            let at = at.unwrap_or(result.len()).min(result.len());
            result.insert(at, format!("{name}: {value}"));
        }
    }
    Ok(result.join("; "))
}

/// The attributes with `name` set to `value`, or without it.
fn with(mut attrs: Vec<Attr>, name: &str, value: Option<&str>) -> Vec<Attr> {
    let at = attrs
        .iter()
        .position(|a| a.prefix.is_none() && a.name.to_lowercase() == name.to_lowercase());
    match (value, at) {
        (None, Some(at)) => {
            attrs.remove(at);
        }
        (Some(value), Some(at)) => value.clone_into(&mut attrs[at].value),
        (Some(value), None) => attrs.push(Attr::plain(name, value)),
        (None, None) => {}
    }
    attrs
}

impl Screen<'_> {
    /// Only the start tag is written again: from the attributes the parser read, so no repeated one comes back.
    fn start_tag(&mut self, element: &SourceElement, attrs: Vec<Attr>) -> Edit {
        let (start, end) = (element.loc.start, element.loc.start_end);
        let written = &self.source[start..end];
        let mut text = written[..name_end(written)].to_owned();
        for a in &attrs {
            text.push(' ');
            if let Some(prefix) = &a.prefix {
                text.push_str(prefix);
                text.push(':');
            }
            text.push_str(&format!("{}=\"{}\"", a.name, escape_attribute(&a.value)));
        }
        text.push_str(if written.ends_with("/>") { " />" } else { ">" });
        if let Data::Element { attrs: kept, .. } = &mut self.document.nodes[element.node].data {
            *kept = attrs;
        }
        Edit { start, end, text }
    }

    fn attrs_of(&self, element: &SourceElement) -> Vec<Attr> {
        self.document.attrs(element.node).to_vec()
    }

    pub(super) fn set_link(
        &mut self,
        target: &SourceElement,
        href: &str,
        text: Option<&str>,
    ) -> Result<Vec<Edit>, PatchError> {
        if target.tag != "a" {
            return refuse(Code::WrongElement, "only a link has somewhere to go");
        }
        assert_url(href, false)?;
        let attrs = with(self.attrs_of(target), "href", Some(href));
        let tag = self.start_tag(target, attrs);
        let Some(text) = text else {
            return Ok(vec![tag]);
        };
        if self.first_text(target.node) == Some(text) {
            return Ok(vec![tag]);
        }
        Ok(vec![tag, self.set_text(target, text)?])
    }

    pub(super) fn set_image(
        &mut self,
        target: &SourceElement,
        src: &str,
        alt: &str,
    ) -> Result<Edit, PatchError> {
        if target.tag != "img" {
            return refuse(Code::WrongElement, "only an image has a source");
        }
        assert_url(src, true)?;
        assert_text(alt)?;
        let attrs = with(
            with(self.attrs_of(target), "src", Some(src)),
            "alt",
            Some(alt),
        );
        Ok(self.start_tag(target, attrs))
    }

    pub(super) fn set_style(
        &mut self,
        target: &SourceElement,
        styles: &Map<String, Value>,
    ) -> Result<Edit, PatchError> {
        let attrs = self.attrs_of(target);
        let style = restyle(attribute(&attrs, "style").unwrap_or(""), styles)?;
        let attrs = with(
            attrs,
            "style",
            Some(style.as_str()).filter(|s| !s.is_empty()),
        );
        Ok(self.start_tag(target, attrs))
    }

    pub(super) fn set_attributes(
        &mut self,
        target: &SourceElement,
        changes: &Map<String, Value>,
    ) -> Result<Edit, PatchError> {
        let mut attrs = self.attrs_of(target);
        for (name, value) in changes {
            if !ATTRIBUTE_NAME.is_match(name) || forbidden(name) {
                return refuse(
                    Code::InvalidAttribute,
                    format!("\"{name}\" cannot be set here"),
                );
            }
            let value = match value {
                Value::Null => None,
                Value::String(value) => Some(value.as_str()),
                _ => return refuse(Code::InvalidValue, "not a text"),
            };
            if let Some(value) = value {
                assert_text(value)?;
                // Paint and filters take `url()` too, in drawings and in `style`; escapes could spell it.
                let outside = if self.namespace(target.node) == SVG {
                    outside_paint(value)
                } else {
                    outside_url(value) || ESCAPED.is_match(value)
                };
                if outside {
                    return refuse(Code::InvalidValue, "it can only point inside this screen");
                }
            }
            attrs = with(attrs, name, value);
        }
        Ok(self.start_tag(target, attrs))
    }
}
