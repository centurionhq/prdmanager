//! parse5 8.1.1's serializer.

use crate::dom::{Attr, Data, Document, Node, HTML};

pub(crate) const VOID: [&str; 18] = [
    "area", "base", "basefont", "bgsound", "br", "col", "embed", "frame", "hr", "img", "input",
    "keygen", "link", "meta", "param", "source", "track", "wbr",
];
const UNESCAPED: [&str; 8] = [
    "style",
    "script",
    "xmp",
    "iframe",
    "noembed",
    "noframes",
    "plaintext",
    "noscript",
];

fn escape(value: &str, quote: bool, out: &mut String) {
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\u{a0}' => out.push_str("&nbsp;"),
            '"' if quote => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
}

pub(crate) fn open_tag(name: &str, attrs: &[Attr], out: &mut String) {
    out.push('<');
    out.push_str(name);
    for attr in attrs {
        out.push(' ');
        if let Some(prefix) = &attr.prefix {
            out.push_str(prefix);
            out.push(':');
        }
        out.push_str(&attr.name);
        out.push_str("=\"");
        escape(&attr.value, true, out);
        out.push('"');
    }
    out.push('>');
}

/// The text of a child of `parent`.
pub(crate) fn text(value: &str, parent: &Node, out: &mut String) {
    match &parent.data {
        Data::Element { name, .. } if &*name.ns == HTML && UNESCAPED.contains(&&*name.local) => {
            out.push_str(value);
        }
        _ => escape(value, false, out),
    }
}

/// The node at `at` and all it holds.
#[must_use]
pub fn outer(document: &Document, at: usize) -> String {
    let mut out = String::new();
    write(&document.nodes, at, &mut out);
    out
}

/// What the node at `at` holds.
#[must_use]
pub fn inner(document: &Document, at: usize) -> String {
    let mut out = String::new();
    for &child in &document.nodes[at].children {
        write(&document.nodes, child, &mut out);
    }
    out
}

fn write(nodes: &[Node], at: usize, out: &mut String) {
    let node = &nodes[at];
    match &node.data {
        Data::Element {
            name,
            attrs,
            content,
            ..
        } => {
            open_tag(&name.local, attrs, out);
            if &*name.ns == HTML && VOID.contains(&&*name.local) {
                return;
            }
            for &child in &nodes[content.unwrap_or(at)].children {
                write(nodes, child, out);
            }
            out.push_str("</");
            out.push_str(&name.local);
            out.push('>');
        }
        Data::Text(value) => match node.parent {
            Some(parent) => text(value, &nodes[parent], out),
            None => escape(value, false, out),
        },
        Data::Comment(value) => {
            out.push_str("<!--");
            out.push_str(value);
            out.push_str("-->");
        }
        Data::Doctype(name) => {
            out.push_str("<!DOCTYPE ");
            out.push_str(name);
            out.push('>');
        }
        Data::Document | Data::Fragment => {
            for &child in &node.children {
                write(nodes, child, out);
            }
        }
    }
}
