//! The tree of a parsed screen, with the places parse5 gives its nodes.

use html5ever::QualName;

pub const HTML: &str = "http://www.w3.org/1999/xhtml";
pub const SVG: &str = "http://www.w3.org/2000/svg";

#[derive(Clone, Debug)]
pub struct Attr {
    pub prefix: Option<String>,
    pub name: String,
    pub value: String,
}

impl Attr {
    pub(crate) fn plain(name: &str, value: &str) -> Self {
        Attr {
            prefix: None,
            name: name.to_owned(),
            value: value.to_owned(),
        }
    }
}

/// The value of the first attribute called `name`, whatever its prefix.
#[must_use]
pub fn attribute<'a>(attrs: &'a [Attr], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|a| a.name == name)
        .map(|a| a.value.as_str())
}

/// Where a node is written, as offsets into the source.
#[derive(Clone, Debug, Default)]
pub struct Loc {
    pub start: usize,
    /// Where the start tag (or, for text, the text) ends.
    pub start_end: usize,
    pub end_tag: Option<(usize, usize)>,
    pub end: usize,
    /// By the name as the tokenizer read it.
    pub attrs: Vec<(String, (usize, usize))>,
}

impl Loc {
    #[must_use]
    pub fn attr(&self, name: &str) -> Option<(usize, usize)> {
        self.attrs
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, at)| *at)
    }
}

#[derive(Debug)]
pub enum Data {
    Document,
    Fragment,
    Doctype(String),
    Comment(String),
    Text(String),
    Element {
        name: QualName,
        attrs: Vec<Attr>,
        /// The content of a `<template>`, which is not among its children.
        content: Option<usize>,
        integration_point: bool,
    },
}

#[derive(Debug)]
pub struct Node {
    pub data: Data,
    pub parent: Option<usize>,
    pub children: Vec<usize>,
    pub loc: Option<Loc>,
}

/// An element as it is read: its name, its namespace and its attributes.
#[derive(Clone, Copy, Debug)]
pub struct ElementRef<'a> {
    pub tag: &'a str,
    pub ns: &'a str,
    pub attrs: &'a [Attr],
}

/// The nodes of a tree; the document is the first.
#[derive(Debug)]
pub struct Document {
    pub nodes: Vec<Node>,
}

pub const ROOT: usize = 0;

impl Document {
    #[must_use]
    pub fn element(&self, at: usize) -> Option<ElementRef<'_>> {
        match &self.nodes[at].data {
            Data::Element { name, attrs, .. } => Some(ElementRef {
                tag: &name.local,
                ns: &name.ns,
                attrs,
            }),
            _ => None,
        }
    }

    #[must_use]
    pub fn tag(&self, at: usize) -> Option<&str> {
        self.element(at).map(|e| e.tag)
    }

    #[must_use]
    pub fn attrs(&self, at: usize) -> &[Attr] {
        self.element(at).map_or(&[], |e| e.attrs)
    }

    #[must_use]
    pub fn text(&self, at: usize) -> Option<&str> {
        match &self.nodes[at].data {
            Data::Text(value) => Some(value),
            _ => None,
        }
    }

    /// Every node under `at`, in the order they are written, without the content of templates.
    #[must_use]
    pub fn descendants(&self, at: usize) -> Vec<usize> {
        let mut found = Vec::new();
        let mut pending: Vec<usize> = self.nodes[at].children.iter().rev().copied().collect();
        while let Some(node) = pending.pop() {
            found.push(node);
            pending.extend(self.nodes[node].children.iter().rev());
        }
        found
    }

    pub(crate) fn add(&mut self, data: Data) -> usize {
        self.nodes.push(Node {
            data,
            parent: None,
            children: Vec::new(),
            loc: None,
        });
        self.nodes.len() - 1
    }

    /// Makes `children` the children of `parent`.
    pub(crate) fn set_children(&mut self, parent: usize, children: Vec<usize>) {
        for &child in &children {
            self.nodes[child].parent = Some(parent);
        }
        self.nodes[parent].children = children;
    }

    pub(crate) fn detach(&mut self, node: usize) {
        if let Some(parent) = self.nodes[node].parent {
            self.nodes[parent].children.retain(|&c| c != node);
        }
    }

    /// Copies the subtree at `at` of `from`; the copy has no parent yet.
    pub(crate) fn graft(&mut self, from: &Document, at: usize) -> usize {
        let data = match &from.nodes[at].data {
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
        let copy = self.add(data);
        let children = from.nodes[at]
            .children
            .iter()
            .map(|&child| self.graft(from, child))
            .collect();
        self.set_children(copy, children);
        copy
    }
}
