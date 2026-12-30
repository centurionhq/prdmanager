//! Port of `export/html.ts`: one screen as a page that stands alone.

use std::sync::LazyLock;

use regex::Regex;

use crate::dom::{serialize, Data, Node};
use crate::sanitize::{embedded_references, sanitized_tree, Files};
use crate::{Design, Error};

/// The policy of an exported page: it can fetch nothing wherever it is opened.
pub const POLICY: &str = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">"#;

pub fn has_class(node: &Node, tag: &str, class: &str) -> bool {
    matches!(&node.data, Data::Element { name, attrs }
        if &*name.local == tag
            && attrs.iter().any(|a| a.name == "class" && a.value.split_whitespace().any(|w| w == class)))
}

/// Takes the speaker notes out of the tree: cut and not hidden, so that no style of the design can show them.
/// The whole element goes, from the tree the page is written from. Node cuts the same stretch out of the
/// written page; they part only on markup that reads back differently, where Node may leave some of a note.
fn cut_notes(nodes: &mut [Node], node: usize) {
    let mut kept = std::mem::take(&mut nodes[node].children);
    kept.retain(|&child| !has_class(&nodes[child], "aside", "notes"));
    for &child in &kept {
        cut_notes(nodes, child);
    }
    nodes[node].children = kept;
}

/// The sanitized tree of the screen at `path`, with what it embeds.
fn tree(design: &Design, path: &str) -> Result<Vec<Node>, Error> {
    let html = design.files.get(path).ok_or(Error::NoScreen)?;
    let referenced = embedded_references(html, path);
    let resources: Files = design
        .files
        .iter()
        .filter(|(name, _)| {
            *name != path && (name.ends_with(".html") || referenced.contains(*name))
        })
        .map(|(name, content)| (name.clone(), content.clone()))
        .collect();
    Ok(sanitized_tree(html, path, &resources, &design.images)?)
}

/// The screen at `path` standing alone, as it would be previewed.
///
/// # Errors
/// [`Error::NoScreen`] or [`Error::DesignTooComplex`].
pub fn standalone(design: &Design, path: &str, deck: bool) -> Result<String, Error> {
    static HEAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"^(<!DOCTYPE html>)?<html(?:"[^"]*"|[^">])*><head(?:"[^"]*"|[^">])*>"#)
            .expect("a constant pattern")
    });
    let mut nodes = tree(design, path)?;
    if deck {
        cut_notes(&mut nodes, 0);
    }
    let mut page = String::new();
    serialize(&nodes, 0, false, &mut page);
    if let Some(css) = design.tokens_css.as_deref().filter(|css| !css.is_empty()) {
        // The head closes at its end tag, which no attribute can spell: `<` is escaped in them.
        if let Some(at) = page.find("</head>") {
            page.insert_str(at, &format!("<style data-cn-tokens=\"\">{css}</style>"));
        }
    }
    if let Some(end) = HEAD.find(&page).map(|found| found.end()) {
        page.insert_str(end, POLICY);
    }
    Ok(page)
}

/// `markup` as the last thing of the body: the serializer's own closing tag is the last one written.
///
/// # Errors
/// [`Error::DesignTooComplex`] without a `</body>`.
pub fn at_end_of_body(html: &str, markup: &str) -> Result<String, Error> {
    let at = html.rfind("</body>").ok_or(Error::DesignTooComplex)?;
    Ok(format!("{}{markup}{}", &html[..at], &html[at..]))
}

/// The screen at `path` as the preview serves it (`preview/listener.ts`): sanitized, with what it
/// embeds, and without the speaker notes of a deck. Another screen only has to exist, so that a link
/// to it is kept; its content is not embedded.
///
/// # Errors
/// [`Error::NoScreen`] or [`Error::DesignTooComplex`].
pub fn preview(design: &Design, path: &str) -> Result<String, Error> {
    let mut nodes = tree(design, path)?;
    if design.deck {
        cut_notes(&mut nodes, 0);
    }
    let mut page = String::new();
    serialize(&nodes, 0, false, &mut page);
    Ok(page)
}
