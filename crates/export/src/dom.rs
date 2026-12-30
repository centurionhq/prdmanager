//! A bounded tree over `html5ever` (the port of `design/parse.ts`) and parse5's serializer.

use std::borrow::Cow;
use std::cell::{Cell, Ref, RefCell};
use std::time::{Duration, Instant};

use html5ever::interface::{ElementFlags, NodeOrText, QuirksMode, TreeSink};
use html5ever::tendril::{StrTendril, TendrilSink};
use html5ever::{expanded_name, local_name, ns, parse_document, Attribute, ParseOpts, QualName};

const MAX_DEPTH: usize = 512;
const MAX_ELEMENTS: usize = 20_000;
const MAX_FOSTERED: usize = 4_000;
const MAX_ATTRIBUTES_PER_TAG: usize = 256;
const MAX_COPIED_ATTRIBUTE_CHARS: usize = 256 * 1024;
/// How much is fed between two looks at whether a limit was passed.
const CHUNK: usize = 4 * 1024;
const PARSE_BUDGET: Duration = Duration::from_secs(1);

#[derive(Debug)]
pub struct TooComplex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attr {
    pub prefix: String,
    /// The namespace URL; empty for a plain attribute.
    pub ns: String,
    pub name: String,
    pub value: String,
}

#[derive(Debug)]
pub enum Data {
    Document,
    Doctype,
    Comment,
    Text(String),
    Element { name: QualName, attrs: Vec<Attr> },
}

#[derive(Debug)]
pub struct Node {
    pub data: Data,
    pub children: Vec<usize>,
    parent: Option<usize>,
}

impl Node {
    #[must_use]
    pub fn text(value: String) -> Self {
        Self {
            data: Data::Text(value),
            children: Vec::new(),
            parent: None,
        }
    }
}

#[derive(Debug)]
pub struct Dom {
    nodes: RefCell<Vec<Node>>,
    elements: Cell<usize>,
    fostered: Cell<usize>,
    attribute_chars: Cell<usize>,
    refused: Cell<bool>,
}

fn attr(attribute: Attribute) -> Attr {
    Attr {
        prefix: attribute
            .name
            .prefix
            .map(|p| p.to_string())
            .unwrap_or_default(),
        ns: attribute.name.ns.to_string(),
        name: attribute.name.local.to_string(),
        value: attribute.value.to_string(),
    }
}

impl Dom {
    fn push(&self, data: Data) -> usize {
        let mut nodes = self.nodes.borrow_mut();
        nodes.push(Node {
            data,
            children: Vec::new(),
            parent: None,
        });
        nodes.len() - 1
    }

    fn insert(&self, parent: usize, at: Option<usize>, child: NodeOrText<usize>) {
        let child = match child {
            NodeOrText::AppendNode(node) => node,
            NodeOrText::AppendText(text) => {
                let mut nodes = self.nodes.borrow_mut();
                let before = match at {
                    Some(position) => position.checked_sub(1).map(|p| nodes[parent].children[p]),
                    None => nodes[parent].children.last().copied(),
                };
                if let Some(Data::Text(existing)) = before.map(|i| &mut nodes[i].data) {
                    existing.push_str(&text);
                    return;
                }
                drop(nodes);
                self.push(Data::Text(text.to_string()))
            }
        };
        self.detach(child);
        let mut nodes = self.nodes.borrow_mut();
        let mut depth = 0;
        let mut up = Some(parent);
        while let Some(node) = up {
            depth += 1;
            if depth > MAX_DEPTH {
                self.refused.set(true);
                break;
            }
            up = nodes[node].parent;
        }
        nodes[child].parent = Some(parent);
        match at {
            Some(position) => nodes[parent].children.insert(position, child),
            None => nodes[parent].children.push(child),
        }
    }

    fn detach(&self, target: usize) {
        let mut nodes = self.nodes.borrow_mut();
        if let Some(parent) = nodes[target].parent.take() {
            nodes[parent].children.retain(|&c| c != target);
        }
    }

    fn foster(&self) {
        self.fostered.set(self.fostered.get() + 1);
        if self.fostered.get() > MAX_FOSTERED {
            self.refused.set(true);
        }
    }

    pub fn nodes(&self) -> Ref<'_, Vec<Node>> {
        self.nodes.borrow()
    }

    pub fn into_nodes(self) -> Vec<Node> {
        self.nodes.into_inner()
    }
}

pub struct Name<'a>(Ref<'a, QualName>);

impl std::fmt::Debug for Name<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl html5ever::interface::ElemName for Name<'_> {
    fn ns(&self) -> &html5ever::Namespace {
        &self.0.ns
    }
    fn local_name(&self) -> &html5ever::LocalName {
        &self.0.local
    }
}

impl TreeSink for Dom {
    type Handle = usize;
    type Output = Self;
    type ElemName<'a> = Name<'a>;

    fn finish(self) -> Self {
        self
    }
    fn parse_error(&self, _: Cow<'static, str>) {}
    fn get_document(&self) -> usize {
        0
    }
    fn elem_name<'a>(&'a self, target: &'a usize) -> Name<'a> {
        Name(Ref::map(self.nodes.borrow(), |nodes| {
            match &nodes[*target].data {
                Data::Element { name, .. } => name,
                _ => unreachable!("html5ever only names elements"),
            }
        }))
    }
    fn create_element(&self, name: QualName, attrs: Vec<Attribute>, _: ElementFlags) -> usize {
        self.elements.set(self.elements.get() + 1);
        let weight: usize = attrs
            .iter()
            .map(|a| a.name.local.len() + a.value.len())
            .sum();
        let left = self.attribute_chars.get().checked_sub(weight);
        self.attribute_chars.set(left.unwrap_or(0));
        if self.elements.get() > MAX_ELEMENTS
            || left.is_none()
            || attrs.len() > MAX_ATTRIBUTES_PER_TAG
        {
            self.refused.set(true);
        }
        let template = name.expanded() == expanded_name!(html "template");
        let node = self.push(Data::Element {
            name,
            attrs: attrs.into_iter().map(attr).collect(),
        });
        if template {
            // The sanitizer drops templates whole: their content only needs somewhere to go.
            self.push(Data::Document);
        }
        node
    }
    fn create_comment(&self, _: StrTendril) -> usize {
        self.push(Data::Comment)
    }
    fn create_pi(&self, _: StrTendril, _: StrTendril) -> usize {
        self.push(Data::Comment)
    }
    fn append(&self, parent: &usize, child: NodeOrText<usize>) {
        self.insert(*parent, None, child);
    }
    fn append_based_on_parent_node(
        &self,
        element: &usize,
        previous: &usize,
        child: NodeOrText<usize>,
    ) {
        if self.nodes.borrow()[*element].parent.is_some() {
            self.append_before_sibling(element, child);
        } else {
            self.insert(*previous, None, child);
        }
    }
    fn append_doctype_to_document(&self, _: StrTendril, _: StrTendril, _: StrTendril) {
        let doctype = self.push(Data::Doctype);
        self.insert(0, None, NodeOrText::AppendNode(doctype));
    }
    fn get_template_contents(&self, target: &usize) -> usize {
        *target + 1
    }
    fn same_node(&self, x: &usize, y: &usize) -> bool {
        x == y
    }
    fn set_quirks_mode(&self, _: QuirksMode) {}
    fn append_before_sibling(&self, sibling: &usize, child: NodeOrText<usize>) {
        self.foster();
        if let NodeOrText::AppendNode(node) = child {
            self.detach(node);
        }
        let (parent, position) = {
            let nodes = self.nodes.borrow();
            let parent = nodes[*sibling].parent.expect("a sibling has a parent");
            (
                parent,
                nodes[parent]
                    .children
                    .iter()
                    .position(|c| c == sibling)
                    .expect("a child of its parent"),
            )
        };
        self.insert(parent, Some(position), child);
    }
    fn add_attrs_if_missing(&self, target: &usize, added: Vec<Attribute>) {
        let mut nodes = self.nodes.borrow_mut();
        if let Data::Element { attrs, .. } = &mut nodes[*target].data {
            for new in added.into_iter().map(attr) {
                if !attrs.iter().any(|a| a.name == new.name && a.ns == new.ns) {
                    attrs.push(new);
                }
            }
            if attrs.len() > MAX_ATTRIBUTES_PER_TAG {
                self.refused.set(true);
            }
        }
    }
    fn remove_from_parent(&self, target: &usize) {
        self.detach(*target);
    }
    fn reparent_children(&self, node: &usize, new_parent: &usize) {
        let children = std::mem::take(&mut self.nodes.borrow_mut()[*node].children);
        let mut nodes = self.nodes.borrow_mut();
        for &child in &children {
            nodes[child].parent = Some(*new_parent);
        }
        nodes[*new_parent].children.extend(children);
    }
}

/// Parses a screen, refusing it as soon as it shows a shape that costs too much.
///
/// # Errors
/// [`TooComplex`] when a limit of `design/parse.ts` is passed.
pub fn parse(source: &str) -> Result<Dom, TooComplex> {
    let sink = Dom {
        nodes: RefCell::new(vec![Node {
            data: Data::Document,
            children: Vec::new(),
            parent: None,
        }]),
        elements: Cell::new(0),
        fostered: Cell::new(0),
        attribute_chars: Cell::new(source.encode_utf16().count() + MAX_COPIED_ATTRIBUTE_CHARS),
        refused: Cell::new(false),
    };
    let mut parser = parse_document(sink, ParseOpts::default());
    // The vendored tokenizer stops at 256 attributes, as parse5 is stopped. The time budget, looked at
    // between chunks, bounds any other shape that costs too much.
    let started = Instant::now();
    let mut rest = source;
    while !rest.is_empty() {
        let mut end = rest.len().min(CHUNK);
        while !rest.is_char_boundary(end) {
            end += 1;
        }
        parser.process(StrTendril::from_slice(&rest[..end]));
        if parser.tokenizer.sink.sink.refused.get() || started.elapsed() > PARSE_BUDGET {
            return Err(TooComplex);
        }
        rest = &rest[end..];
    }
    let dom = parser.finish();
    if dom.refused.get() {
        return Err(TooComplex);
    }
    Ok(dom)
}

pub fn escape(text: &str, attribute: bool, out: &mut String) {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\u{a0}' => out.push_str("&nbsp;"),
            '"' if attribute => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
}

/// parse5's `serialize` of the subtree below `node`.
pub fn serialize(nodes: &[Node], node: usize, raw_text: bool, out: &mut String) {
    for &child in &nodes[node].children {
        match &nodes[child].data {
            Data::Element { name, attrs } => {
                let tag: &str = &name.local;
                out.push('<');
                out.push_str(tag);
                for a in attrs {
                    out.push(' ');
                    if a.ns == *ns!(xml) {
                        out.push_str("xml:");
                    } else if a.ns == *ns!(xmlns) && a.name != "xmlns" {
                        out.push_str("xmlns:");
                    } else if a.ns == *ns!(xlink) {
                        out.push_str("xlink:");
                    }
                    out.push_str(&a.name);
                    out.push_str("=\"");
                    escape(&a.value, true, out);
                    out.push('"');
                }
                out.push('>');
                let html = name.ns == ns!(html);
                let void = html
                    && matches!(
                        name.local,
                        local_name!("br")
                            | local_name!("col")
                            | local_name!("hr")
                            | local_name!("img")
                            | local_name!("input")
                            | local_name!("link")
                            | local_name!("meta")
                            | local_name!("wbr")
                    );
                if !void {
                    serialize(
                        nodes,
                        child,
                        html && name.local == local_name!("style"),
                        out,
                    );
                    out.push_str("</");
                    out.push_str(tag);
                    out.push('>');
                }
            }
            Data::Text(text) if raw_text => out.push_str(text),
            Data::Text(text) => escape(text, false, out),
            Data::Doctype => out.push_str("<!DOCTYPE html>"),
            Data::Comment | Data::Document => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn a_tag_passes_the_limit_of_attributes_at_the_257th_as_in_node() {
        let tag = |count: usize| {
            let names: Vec<String> = (0..count).map(|i| format!("a{i}")).collect();
            format!("<p {}>x</p>", names.join(" "))
        };
        assert!(parse(&tag(256)).is_ok());
        assert!(parse(&tag(257)).is_err());
        // The vendored tokenizer stops there: without that this takes seconds of CPU.
        let started = std::time::Instant::now();
        assert!(parse(&tag(90_000)).is_err());
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
    }
}
