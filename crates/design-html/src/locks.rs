//! What a lock protects (`lock-guard.ts`, SDD-163): every element of the parsed screen that carries the locked
//! id, with everything inside it, and that it goes on existing and being shown. It is compared as parsed, so
//! that how a tag is quoted does not matter and what would hide or swallow the element does.
//!
//! ```
//! use prdm_design_html::locks::changed;
//!
//! let before = r#"<p data-cn-id="a">uno</p>"#;
//! assert!(changed(Some(before), Some("<p data-cn-id='a'>uno</p>"), &["a"]).is_empty());
//! assert_eq!(changed(Some(before), Some("<p>uno</p>"), &["a"])[0].tag, "p");
//! ```

use std::collections::HashMap;
use std::fmt::Write as _;

use sha2::{Digest, Sha256};

use crate::dom::{attribute, Data, Document, HTML, ROOT, SVG};
use crate::parse::parse_document;
use crate::sanitize::{has, HTML_ELEMENTS, SVG_ELEMENTS};

const ID_ATTRIBUTE: &str = "data-cn-id";

/// Shut, or showing something else, unless something outside the lock says otherwise.
const KEPT_OUT_OF_SIGHT: [&str; 5] = ["details", "dialog", "datalist", "progress", "meter"];

/// A locked element a write touched.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Element {
    pub id: String,
    pub tag: String,
}

/// Whether the element itself would be in what is served; a `<link>` or a `<meta>` is nothing to see.
#[must_use]
pub fn survives_sanitizing(tag: &str, ns: &str) -> bool {
    if ns == SVG {
        has(SVG_ELEMENTS, tag)
    } else {
        ns == HTML && has(HTML_ELEMENTS, tag)
    }
}

/// The elements of a screen that carry an id, by id, as written: the copies the parser makes included.
struct Screen {
    document: Option<Document>,
    carriers: HashMap<String, Vec<usize>>,
    /// The digest of each subtree already read: locked elements can sit inside one another.
    digests: HashMap<usize, [u8; 32]>,
}

impl Screen {
    /// A screen the parser refuses, or that is not there, carries nothing.
    fn read(content: Option<&str>) -> Self {
        let document = content.and_then(|content| parse_document(content).ok());
        let mut carriers: HashMap<String, Vec<usize>> = HashMap::new();
        if let Some(document) = &document {
            for at in document.descendants(ROOT) {
                if let Some(id) = attribute(document.attrs(at), ID_ATTRIBUTE) {
                    carriers.entry(id.to_owned()).or_default().push(at);
                }
            }
        }
        Self {
            document,
            carriers,
            digests: HashMap::new(),
        }
    }

    fn of(&self, id: &str) -> &[usize] {
        self.carriers.get(id).map_or(&[], Vec::as_slice)
    }

    fn tag(&self, at: usize) -> &str {
        let document = self.document.as_ref();
        document.and_then(|d| d.tag(at)).unwrap_or_default()
    }

    /// Where the preview would have the element, and all of its subtree.
    fn state(&mut self, at: usize) -> (bool, usize, [u8; 32]) {
        let Some(document) = &self.document else {
            return (false, 0, [0; 32]);
        };
        let (mut dropped, mut kept) = (false, 0);
        let mut node = Some(at);
        while let Some((current, element)) = node.and_then(|n| Some((n, document.element(n)?))) {
            dropped |= !survives_sanitizing(element.tag, element.ns);
            if current != at && KEPT_OUT_OF_SIGHT.contains(&element.tag) {
                kept += 1;
            }
            node = document.nodes[current].parent;
        }
        let digest = subtree_digest(document, at, &mut self.digests);
        (dropped, kept, digest)
    }
}

/// The node itself, every piece quoted so that no two are written alike, and the digests of its children.
fn subtree_digest(
    document: &Document,
    at: usize,
    known: &mut HashMap<usize, [u8; 32]>,
) -> [u8; 32] {
    if let Some(&digest) = known.get(&at) {
        return digest;
    }
    let mut out = String::new();
    let mut children: &[usize] = &document.nodes[at].children;
    // Writing to a `String` cannot fail.
    match &document.nodes[at].data {
        Data::Element {
            name,
            attrs,
            content,
            ..
        } => {
            let _ = write!(out, "<{:?} {:?}", &*name.local, &*name.ns);
            for attr in attrs {
                let prefix = attr.prefix.as_deref().unwrap_or_default();
                let _ = write!(out, " {prefix:?}:{:?}={:?}", attr.name, attr.value);
            }
            if let Some(content) = content {
                children = &document.nodes[*content].children;
            }
        }
        Data::Text(value) => {
            let _ = write!(out, "<t{value:?}");
        }
        Data::Comment(value) => {
            let _ = write!(out, "<c{value:?}");
        }
        _ => out.push('<'),
    }
    // The count closes the header: the digests after it have a fixed length.
    let _ = write!(out, ">{}:", children.len());
    let mut hash = Sha256::new();
    hash.update(out.as_bytes());
    for &child in children {
        hash.update(subtree_digest(document, child, known));
    }
    let digest: [u8; 32] = hash.finalize().into();
    known.insert(at, digest);
    digest
}

/// Of `locked`, the elements that were there and that the write changed, hid or removed.
#[must_use]
pub fn changed(before: Option<&str>, after: Option<&str>, locked: &[&str]) -> Vec<Element> {
    if locked.is_empty() || before == after {
        return Vec::new();
    }
    let (mut before, mut after) = (Screen::read(before), Screen::read(after));
    let states = |screen: &mut Screen, id: &str| -> Vec<(bool, usize, [u8; 32])> {
        let carriers = screen.of(id).to_vec();
        carriers.into_iter().map(|at| screen.state(at)).collect()
    };
    locked
        .iter()
        .filter_map(|&id| {
            let &first = before.of(id).first()?;
            (states(&mut before, id) != states(&mut after, id)).then(|| Element {
                id: id.to_owned(),
                tag: before.tag(first).to_owned(),
            })
        })
        .collect()
}

/// Of `locked`, the elements that `written` holds more copies of. Ids are handed out again when a screen is
/// saved, so a second copy of a locked element could take its lock and leave the one on screen free.
#[must_use]
pub fn repeated(before: Option<&str>, written: &str, locked: &[&str]) -> Vec<Element> {
    if locked.is_empty() {
        return Vec::new();
    }
    let (before, after) = (Screen::read(before), Screen::read(Some(written)));
    locked
        .iter()
        .filter_map(|&id| {
            let now = after.of(id);
            (now.len() > before.of(id).len().max(1)).then(|| Element {
                id: id.to_owned(),
                tag: after.tag(now[0]).to_owned(),
            })
        })
        .collect()
}

/// Whether every one of `ids` is locked, or inside an element that is: what is asked about them could only be
/// refused.
#[must_use]
pub fn all_under_lock(content: &str, locked: &[&str], ids: &[&str]) -> bool {
    if locked.is_empty() {
        return false;
    }
    let screen = Screen::read(Some(content));
    let Some(document) = &screen.document else {
        return ids.is_empty();
    };
    ids.iter().all(|&id| {
        let mut node = screen.of(id).first().copied();
        while let Some(at) = node.filter(|&at| document.element(at).is_some()) {
            if locked.contains(&attribute(document.attrs(at), ID_ATTRIBUTE).unwrap_or_default()) {
                return true;
            }
            node = document.nodes[at].parent;
        }
        false
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: &str = r#"<div data-cn-id="box"><p data-cn-id="p" class="a">uno</p></div>"#;

    fn touched(after: &str) -> Vec<String> {
        let found = changed(Some(SCREEN), Some(after), &["p"]);
        found.into_iter().map(|element| element.id).collect()
    }

    #[test]
    fn what_changes_hides_or_removes_a_locked_element_is_told() {
        for after in [
            r#"<div data-cn-id="box"><p data-cn-id="p" class="a">dos</p></div>"#,
            r#"<div data-cn-id="box"><p data-cn-id="p" class="b">uno</p></div>"#,
            r#"<div data-cn-id="box"></div>"#,
            r#"<template><p data-cn-id="p" class="a">uno</p></template>"#,
            r#"<details><p data-cn-id="p" class="a">uno</p></details>"#,
            r#"<object><p data-cn-id="p" class="a">uno</p></object>"#,
        ] {
            assert_eq!(touched(after), ["p"], "{after}");
        }
        assert_eq!(changed(Some(SCREEN), None, &["p"]).len(), 1);
    }

    #[test]
    fn what_leaves_it_as_parsed_is_not() {
        let around = r"<h1>nuevo</h1><section><p data-cn-id='p' class='a'>uno</p></section>";
        assert!(touched(around).is_empty());
        assert!(changed(Some(SCREEN), Some("<p></p>"), &["other"]).is_empty());
    }

    #[test]
    fn a_second_copy_of_a_locked_element_is_told() {
        let twice = format!("{SCREEN}<b data-cn-id=\"p\">x</b>");
        assert_eq!(repeated(Some(SCREEN), &twice, &["p"])[0].tag, "p");
        assert!(repeated(Some(&twice), &twice, &["p"]).is_empty());
        assert!(repeated(Some(SCREEN), SCREEN, &["p"]).is_empty());
    }

    #[test]
    fn what_is_inside_a_lock_is_under_it() {
        assert!(all_under_lock(SCREEN, &["box"], &["p", "box"]));
        assert!(!all_under_lock(SCREEN, &["p"], &["p", "box"]));
        assert!(!all_under_lock(SCREEN, &[], &[]));
    }

    #[test]
    fn locks_inside_one_another_are_each_compared() {
        let found = changed(
            Some(SCREEN),
            Some(&SCREEN.replace("uno", "dos")),
            &["box", "p"],
        );
        assert_eq!(found.len(), 2);
        assert!(changed(
            Some(SCREEN),
            Some(&format!("<h1>x</h1>{SCREEN}")),
            &["box", "p"]
        )
        .is_empty());
    }
}
