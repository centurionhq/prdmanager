//! The element that takes another one's place (`replace-element.ts`). Its HTML is written by the model, so it
//! is parsed first and only what is checked here is written out again, by the serializer: nothing of the text as
//! it came reaches the design.

use std::collections::HashSet;

use super::structure::movable;
use super::{Edit, Screen};
use crate::checks::{
    assert_style_value, assert_text, assert_url, declarations, outside_paint, refuse, Code,
    PatchError,
};
use crate::dom::{attribute, Attr, Data, Document, HTML, SVG};
use crate::ids::{SourceElement, ID_ATTRIBUTE};
use crate::js::{self, regex};
use crate::parse::{parse_document, parse_fragment};
use crate::sanitize::{has, HTML_ELEMENTS, SVG_ELEMENTS};
use crate::serialize::outer;

/// What speaks for the whole screen, not for one element of it.
const WHOLE_SCREEN: &str = "html head body title style";
/// Run code, send or fetch something, or are Centurion's own.
const FORBIDDEN_NAMES: &str =
    "srcset srcdoc action formaction nonce http-equiv is ping poster background data xml:base";

regex!(DOCUMENT_TAG, r"(?i-u:</?(html|head|body))[\s/>]");
regex!(EXPRESSION, r"@|(?i-u:expression)\s*\(");

fn check_attribute(tag: &str, svg: bool, attr: &Attr) -> Result<(), PatchError> {
    let full = attr
        .prefix
        .as_ref()
        .map_or_else(|| attr.name.clone(), |p| format!("{p}:{}", attr.name))
        .to_lowercase();
    if full.starts_with("on") || full == "data-cn-href" || has(FORBIDDEN_NAMES, &full) {
        return refuse(Code::InvalidAttribute, format!("\"{full}\" cannot be set"));
    }
    let value = attr.value.as_str();
    assert_text(value)?;
    // The namespace declarations of a drawing name a namespace; nothing is loaded from them.
    if attr.prefix.as_deref() == Some("xmlns") || full == "xmlns" {
        return Ok(());
    }
    match attr.name.as_str() {
        "href" => {
            let elsewhere = if svg {
                !value.starts_with('#')
            } else {
                tag != "a"
            };
            if elsewhere {
                return refuse(Code::InvalidValue, "it can only point inside the design");
            }
            if !value.starts_with('#') {
                assert_url(value, false)?;
            }
        }
        "src" => {
            if svg || tag != "img" {
                return refuse(Code::InvalidAttribute, "only an image has a source");
            }
            assert_url(value, true)?;
        }
        "style" => {
            for declaration in declarations(value)? {
                // `slice(indexOf(':') + 1)`: the whole of it when there is no colon.
                assert_style_value(
                    declaration
                        .split_once(':')
                        .map_or(declaration.as_str(), |(_, v)| v),
                )?;
            }
            if EXPRESSION.is_match(value) {
                return refuse(Code::InvalidValue, "not a list of CSS declarations");
            }
        }
        _ if svg && outside_paint(value) => {
            return refuse(Code::InvalidValue, "it can only point inside this screen");
        }
        _ => {}
    }
    Ok(())
}

/// Checks the element at `at` and its attributes; says its name.
fn check(document: &Document, at: usize) -> Result<String, PatchError> {
    let Some(element) = document.element(at) else {
        return refuse(Code::InvalidReplacement, "it has to be exactly one element");
    };
    let svg = element.ns == SVG;
    let known = if element.ns == HTML {
        has(HTML_ELEMENTS, element.tag) && !has(WHOLE_SCREEN, element.tag)
    } else {
        svg && has(SVG_ELEMENTS, element.tag)
    };
    if !known {
        return refuse(
            Code::InvalidReplacement,
            format!("<{}> cannot be put in a design", element.tag),
        );
    }
    for attr in element.attrs {
        check_attribute(element.tag, svg, attr)?;
    }
    Ok(element.tag.to_owned())
}

fn id_of(document: &Document, at: usize) -> Option<String> {
    attribute(document.attrs(at), ID_ATTRIBUTE).map(str::to_owned)
}

fn set_id(document: &mut Document, at: usize, id: Option<String>) {
    if let Data::Element { attrs, .. } = &mut document.nodes[at].data {
        attrs.retain(|a| a.name != ID_ATTRIBUTE);
        if let Some(value) = id {
            attrs.insert(0, Attr::plain(ID_ATTRIBUTE, &value));
        }
    }
}

/// Checks every element under `at` and gives it its id: the one it already had inside the target, and a new one
/// otherwise, so that no id is taken from elsewhere in the screen.
fn prepare(
    document: &mut Document,
    at: usize,
    keepable: &mut HashSet<String>,
    drawing: bool,
    create: &mut dyn FnMut() -> String,
) -> Result<(), PatchError> {
    for child in document.nodes[at].children.clone() {
        if matches!(document.nodes[child].data, Data::Comment(_)) {
            return refuse(Code::InvalidReplacement, "no comments");
        }
        if document.element(child).is_none() {
            continue;
        }
        let tag = check(document, child)?;
        let marked = !drawing && tag != "br" && tag != "wbr";
        let kept = id_of(document, child).filter(|had| keepable.remove(had));
        set_id(document, child, kept.or_else(|| marked.then(&mut *create)));
        prepare(document, child, keepable, drawing || tag == "svg", create)?;
    }
    Ok(())
}

impl Screen<'_> {
    /// The one element `html` writes, as it reads where the target is, checked.
    fn replacement(
        &self,
        html: &str,
        parent: usize,
        target: &SourceElement,
        create: &mut dyn FnMut() -> String,
    ) -> Result<(Document, usize), PatchError> {
        let Some(context) = self.document.element(parent) else {
            return refuse(Code::UnsafeSource, super::NOT_AS_ASKED);
        };
        // Refuses the shapes that are expensive to parse before the fragment is parsed.
        parse_document(html)?;
        let (mut fragment, root) = parse_fragment(html, context.ns, context.tag)?;
        let written: Vec<usize> = fragment.nodes[root]
            .children
            .iter()
            .copied()
            .filter(|&c| !fragment.text(c).is_some_and(|t| js::trim(t).is_empty()))
            .collect();
        let element = match written[..] {
            [one] if fragment.element(one).is_some() => one,
            _ => return refuse(Code::InvalidReplacement, "it has to be exactly one element"),
        };
        // A whole document, or a `<body>`, loses its tags in a fragment.
        if DOCUMENT_TAG.is_match(html) {
            return refuse(Code::InvalidReplacement, "it has to be exactly one element");
        }
        let tag = check(&fragment, element)?;
        let id = target.id.clone().unwrap_or_default();
        if id_of(&fragment, element).is_some_and(|had| had != id) {
            return refuse(
                Code::InvalidReplacement,
                format!("the element keeps its own id, \"{id}\""),
            );
        }
        set_id(&mut fragment, element, Some(id.clone()));
        let mut keepable: HashSet<String> = self
            .document
            .descendants(target.node)
            .into_iter()
            .filter_map(|c| id_of(&self.document, c))
            .collect();
        keepable.remove(&id);
        prepare(&mut fragment, element, &mut keepable, tag == "svg", create)?;
        Ok((fragment, element))
    }

    /// Puts the checked element where the target was, in the source and in the tree.
    pub(super) fn replace(
        &mut self,
        target: &SourceElement,
        html: &str,
        create: &mut dyn FnMut() -> String,
    ) -> Result<Edit, PatchError> {
        movable(target)?;
        let parent = self.parent_of(target.node)?;
        let (fragment, element) = self.replacement(html, parent, target, create)?;
        let extent = self.extent(target);
        let element = self.document.graft(&fragment, element);
        let siblings = self.document.nodes[parent]
            .children
            .iter()
            .map(|&c| if c == target.node { element } else { c })
            .collect();
        self.document.set_children(parent, siblings);
        Ok(Edit {
            start: extent.start,
            end: extent.end,
            text: outer(&self.document, element),
        })
    }
}
