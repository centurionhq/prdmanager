//! `replace-element.ts`: the one operation that takes markup the model wrote. It is read as a fragment, every
//! element and attribute is checked against the allowlists, and only the serializer writes it out.

use std::collections::HashSet;
use std::sync::LazyLock;

use html5ever::Namespace;
use regex::Regex;

use crate::dom::{Attr, Data, Dom, HTML, SVG};
use crate::edit::{declarations, outside_url, style_value, url_inside, ID, OUTSIDE_PAINT};
use crate::parse::{parse_document, parse_fragment};
use crate::sanitize::{has, js_trim, HTML_ELEMENTS, SVG_ELEMENTS};

const WHOLE_SCREEN: [&str; 5] = ["html", "head", "body", "title", "style"];

static FORBIDDEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\A(on|data-cn-href\z)|\A(srcset|srcdoc|action|formaction|nonce|http-equiv|is|ping|poster|background|data|xml:base)\z").expect("a valid pattern")
});
static DOCUMENT_TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i-u:</?(html|head|body))[\s\u{feff}/>]").expect("a valid pattern")
});
static EXPRESSION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"@|(?i-u:expression)[\s\u{feff}]*\(").expect("a valid pattern"));

fn check_attribute(tag: &str, svg: bool, attr: &Attr) -> Result<(), &'static str> {
    let full = attr
        .prefix
        .as_ref()
        .map_or_else(|| attr.name.clone(), |p| format!("{p}:{}", attr.name))
        .to_lowercase();
    if FORBIDDEN.is_match(&full) {
        return Err("invalid_attribute");
    }
    let value = attr.value.as_str();
    if value.contains('\0') {
        return Err("invalid_value");
    }
    if attr.prefix.as_deref() == Some("xmlns") || full == "xmlns" {
        return Ok(());
    }
    match attr.name.as_str() {
        "href" => {
            if if svg {
                !value.starts_with('#')
            } else {
                tag != "a"
            } || (!value.starts_with('#') && !url_inside(value, false))
            {
                return Err("invalid_value");
            }
        }
        "src" => {
            if svg || tag != "img" {
                return Err("invalid_attribute");
            }
            if !url_inside(value, true) {
                return Err("invalid_value");
            }
        }
        "style" => {
            for declaration in declarations(value)? {
                // `slice(indexOf(':') + 1)`: the whole of it when there is no colon.
                if !style_value(
                    declaration
                        .split_once(':')
                        .map_or(declaration.as_str(), |(_, v)| v),
                ) {
                    return Err("invalid_value");
                }
            }
            if EXPRESSION.is_match(value) {
                return Err("invalid_value");
            }
        }
        _ if svg && (OUTSIDE_PAINT.is_match(value) || outside_url(value)) => {
            return Err("invalid_value")
        }
        _ => {}
    }
    Ok(())
}

fn check(dom: &Dom, at: usize) -> Result<(String, Vec<Attr>), &'static str> {
    let nodes = dom.nodes.borrow();
    let Data::Element { name, attrs, .. } = &nodes[at].data else {
        return Err("invalid_replacement");
    };
    let tag = name.local.to_string();
    let svg = &*name.ns == SVG;
    let known = if &*name.ns == HTML {
        has(HTML_ELEMENTS, &tag) && !WHOLE_SCREEN.contains(&tag.as_str())
    } else {
        svg && has(SVG_ELEMENTS, &tag)
    };
    if !known {
        return Err("invalid_replacement");
    }
    for attr in attrs {
        check_attribute(&tag, svg, attr)?;
    }
    Ok((tag, attrs.clone()))
}

fn id_of(attrs: &[Attr]) -> Option<String> {
    attrs.iter().find(|a| a.name == ID).map(|a| a.value.clone())
}

fn set_id(dom: &Dom, at: usize, id: Option<String>) {
    if let Data::Element { attrs, .. } = &mut dom.nodes.borrow_mut()[at].data {
        attrs.retain(|a| a.name != ID);
        if let Some(value) = id {
            attrs.insert(
                0,
                Attr {
                    prefix: None,
                    name: ID.to_owned(),
                    value,
                },
            );
        }
    }
}

fn ids_under(dom: &Dom, at: usize, found: &mut HashSet<String>) {
    let nodes = dom.nodes.borrow();
    for &child in &nodes[at].children {
        if let Data::Element { attrs, .. } = &nodes[child].data {
            found.extend(id_of(attrs));
            ids_under(dom, child, found);
        }
    }
}

fn prepare(
    dom: &Dom,
    at: usize,
    keepable: &mut HashSet<String>,
    drawing: bool,
    create: &mut dyn FnMut() -> String,
) -> Result<(), &'static str> {
    let children = dom.nodes.borrow()[at].children.clone();
    for child in children {
        match dom.nodes.borrow()[child].data {
            Data::Comment(_) => return Err("invalid_replacement"),
            Data::Element { .. } => {}
            _ => continue,
        }
        let (tag, attrs) = check(dom, child)?;
        let marked = !drawing && tag != "br" && tag != "wbr";
        let kept = id_of(&attrs).filter(|had| keepable.remove(had));
        set_id(dom, child, kept.or_else(|| marked.then(&mut *create)));
        prepare(dom, child, keepable, drawing || tag == "svg", create)?;
    }
    Ok(())
}

/// The checked element `html` writes, as it reads inside `parent`; `old` is the one it takes the place of.
pub fn replacement(
    html: &str,
    ns: Namespace,
    parent: &str,
    old: (&Dom, usize),
    id: &str,
    create: &mut dyn FnMut() -> String,
) -> Result<(Dom, usize), &'static str> {
    // Refuses the shapes that are expensive to parse before the fragment is parsed.
    parse_document(html).map_err(|_| "too_complex")?;
    let (dom, root) = parse_fragment(html, ns, parent).map_err(|_| "too_complex")?;
    let element = {
        let nodes = dom.nodes.borrow();
        let written: Vec<usize> = nodes[root]
            .children
            .iter()
            .copied()
            .filter(|&c| !matches!(&nodes[c].data, Data::Text(t) if js_trim(t).is_empty()))
            .collect();
        match written[..] {
            [one] if matches!(nodes[one].data, Data::Element { .. }) => one,
            _ => return Err("invalid_replacement"),
        }
    };
    if DOCUMENT_TAG.is_match(html) {
        return Err("invalid_replacement");
    }
    let (tag, attrs) = check(&dom, element)?;
    if id_of(&attrs).is_some_and(|had| had != id) {
        return Err("invalid_replacement");
    }
    set_id(&dom, element, Some(id.to_owned()));
    let mut keepable = HashSet::new();
    ids_under(old.0, old.1, &mut keepable);
    keepable.remove(id);
    prepare(&dom, element, &mut keepable, tag == "svg", create)?;
    Ok((dom, element))
}

/// Copies the subtree at `at` of `from` into `to`; the new root has no parent yet.
pub fn graft(to: &Dom, from: &Dom, at: usize) -> usize {
    let (data, children) = {
        let nodes = from.nodes.borrow();
        let data = match &nodes[at].data {
            Data::Element {
                name,
                attrs,
                integration_point,
                ..
            } => Data::Element {
                name: name.clone(),
                attrs: attrs.clone(),
                content: None,
                integration_point: *integration_point,
            },
            Data::Text(value) => Data::Text(value.clone()),
            Data::Comment(value) => Data::Comment(value.clone()),
            _ => Data::Fragment,
        };
        (data, nodes[at].children.clone())
    };
    let copy = to.add(data, None);
    for child in children {
        let child = graft(to, from, child);
        let mut nodes = to.nodes.borrow_mut();
        nodes[child].parent = Some(copy);
        nodes[copy].children.push(child);
    }
    copy
}
