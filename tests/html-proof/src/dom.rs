//! The tree html5ever builds, with the locations parse5 gives its nodes and the refusals of `parse.ts`.
//! Offsets are bytes of the source as it was written; `main.rs` turns them into UTF-16 for the comparison.

use std::borrow::Cow;
use std::cell::{Cell, Ref, RefCell};
use std::collections::{HashSet, VecDeque};

use html5ever::interface::{ElementFlags, NodeOrText, QuirksMode, TreeSink};
use html5ever::tendril::StrTendril;
use html5ever::{Attribute, LocalName, Namespace, QualName};

pub const HTML: &str = "http://www.w3.org/1999/xhtml";
pub const SVG: &str = "http://www.w3.org/2000/svg";

const END_OF_HTML: u64 = u64::MAX - 1;
pub const MAX_DEPTH: usize = 512;
pub const MAX_ELEMENTS: usize = 20_000;
pub const MAX_FOSTERED: usize = 4_000;
pub const MAX_ATTRIBUTES_PER_TAG: usize = 256;
pub const MAX_ROOT_ATTRIBUTES: usize = 64;
pub const MAX_COPIED_ATTRIBUTE_CHARS: usize = 256 * 1024;

#[derive(Clone, Debug)]
pub struct Attr {
    pub prefix: Option<String>,
    pub name: String,
    pub value: String,
}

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

/// The token being processed, which is what an element popped or a piece of text appended is closed by.
#[derive(Clone, Debug, Default)]
pub struct Closing {
    pub end_tag: Option<LocalName>,
    pub eof: bool,
    pub located: bool,
    pub start: usize,
    pub end: usize,
}

#[derive(Default)]
pub struct Dom {
    pub nodes: RefCell<Vec<Node>>,
    pub closing: RefCell<Closing>,
    /// Start tags, by the number given to their token.
    pub origins: RefCell<Vec<Loc>>,
    pending: Cell<usize>,
    /// Text handed to the tree builder and not yet appended, with where it is written.
    pub texts: RefCell<VecDeque<(String, usize, usize)>>,
    elements: Cell<usize>,
    fostered: Cell<usize>,
    pub attribute_chars: Cell<usize>,
    pub refused: Cell<bool>,
    pub ended_body: Cell<bool>,
    pub ended_html: Cell<bool>,
    /// Where the comment being read is written.
    pub comment: Cell<Option<(usize, usize)>>,
}

pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn attr(attribute: &Attribute) -> Attr {
    Attr {
        prefix: attribute
            .name
            .prefix
            .as_ref()
            .map(ToString::to_string)
            .filter(|p| !p.is_empty()),
        name: attribute.name.local.to_string(),
        value: attribute.value.to_string(),
    }
}

impl Dom {
    pub fn new(source_units: usize) -> Self {
        let dom = Dom::default();
        dom.attribute_chars
            .set(source_units + MAX_COPIED_ATTRIBUTE_CHARS);
        dom.add(Data::Document, None);
        dom
    }

    pub fn add(&self, data: Data, loc: Option<Loc>) -> usize {
        let mut nodes = self.nodes.borrow_mut();
        nodes.push(Node {
            data,
            parent: None,
            children: Vec::new(),
            loc,
        });
        nodes.len() - 1
    }

    fn detach(&self, node: usize) {
        let mut nodes = self.nodes.borrow_mut();
        if let Some(parent) = nodes[node].parent.take() {
            if let Some(at) = nodes[parent].children.iter().rposition(|&c| c == node) {
                nodes[parent].children.remove(at);
            }
        }
    }

    fn check_depth(&self, node: usize) {
        let nodes = self.nodes.borrow();
        let Data::Element { name, .. } = &nodes[node].data else {
            return;
        };
        // A void element is never on the stack of open elements, which is what parse5 bounds.
        if &*name.ns == HTML && crate::serialize::VOID.contains(&&*name.local) {
            return;
        }
        let mut depth = 0;
        let mut at = node;
        while let Some(parent) = nodes[at].parent {
            at = parent;
            depth += 1;
            if depth > MAX_DEPTH {
                self.refused.set(true);
                return;
            }
        }
    }

    /// Where the text being appended is written: the oldest piece that ends like it.
    fn text_span(&self, text: &str) -> Option<(usize, usize)> {
        let mut texts = self.texts.borrow_mut();
        while let Some((piece, start, end)) = texts.pop_front() {
            if piece.ends_with(text) {
                return Some((start, end));
            }
        }
        None
    }

    fn place(&self, parent: usize, at: usize, child: NodeOrText<usize>) {
        match child {
            NodeOrText::AppendNode(node) => {
                {
                    let mut nodes = self.nodes.borrow_mut();
                    nodes[node].parent = Some(parent);
                    let at = at.min(nodes[parent].children.len());
                    nodes[parent].children.insert(at, node);
                }
                self.check_depth(node);
            }
            NodeOrText::AppendText(text) => {
                let span = self.text_span(&text);
                let previous = at
                    .checked_sub(1)
                    .and_then(|i| self.nodes.borrow()[parent].children.get(i).copied());
                if let Some(previous) = previous {
                    let mut nodes = self.nodes.borrow_mut();
                    let node = &mut nodes[previous];
                    if let Data::Text(value) = &mut node.data {
                        value.push_str(&text);
                        if let Some((start, end)) = span {
                            match &mut node.loc {
                                Some(loc) => {
                                    loc.end = end;
                                    loc.start_end = end;
                                }
                                None => {
                                    node.loc = Some(Loc {
                                        start,
                                        start_end: end,
                                        end,
                                        ..Loc::default()
                                    })
                                }
                            }
                        }
                        return;
                    }
                }
                let loc = span.map(|(start, end)| Loc {
                    start,
                    start_end: end,
                    end,
                    ..Loc::default()
                });
                let node = self.add(Data::Text(text.to_string()), loc);
                let mut nodes = self.nodes.borrow_mut();
                nodes[node].parent = Some(parent);
                let at = at.min(nodes[parent].children.len());
                nodes[parent].children.insert(at, node);
            }
        }
    }

    /// parse5's `_setEndLocation`.
    pub fn close(&self, node: usize) {
        let closing = self.closing.borrow();
        if !closing.located {
            return;
        }
        let mut nodes = self.nodes.borrow_mut();
        if closing.eof {
            let html = nodes[0]
                .children
                .iter()
                .copied()
                .find(|&c| matches!(nodes[c].data, Data::Element { .. }));
            let second = html.and_then(|h| nodes[h].children.iter().copied().filter(|&c| matches!(&nodes[c].data, Data::Element { name, .. } if matches!(&*name.local, "body" | "frameset"))).next_back());
            if (Some(node) == html || Some(node) == second)
                && html.is_none_or(|h| nodes[h].loc.as_ref().is_none_or(|l| l.end_tag.is_some()))
            {
                return;
            }
        }
        let Node {
            data: Data::Element { name, .. },
            loc: Some(loc),
            ..
        } = &mut nodes[node]
        else {
            return;
        };
        // parse5 never puts a void element on its stack, so nothing moves where it ends.
        if &*name.ns == HTML && crate::serialize::VOID.contains(&&*name.local) {
            return;
        }
        let matches = closing.end_tag.as_ref().is_some_and(|tag| {
            if &*name.ns == HTML {
                tag == &name.local
            } else {
                tag.eq_ignore_ascii_case(&name.local)
            }
        });
        if matches {
            loc.end_tag = Some((closing.start, closing.end));
            loc.end = closing.end;
        } else if !(closing.eof && loc.end_tag.is_some()) {
            loc.end = closing.start;
        }
    }
}

#[derive(Debug)]
pub struct Name(Namespace, LocalName);

impl html5ever::interface::ElemName for Name {
    fn ns(&self) -> &Namespace {
        &self.0
    }
    fn local_name(&self) -> &LocalName {
        &self.1
    }
}

impl TreeSink for Dom {
    type Handle = usize;
    type Output = Self;
    type ElemName<'a> = Name;

    fn finish(self) -> Self {
        self
    }
    fn parse_error(&self, _: Cow<'static, str>) {}
    fn get_document(&self) -> usize {
        0
    }
    fn set_quirks_mode(&self, _: QuirksMode) {}
    fn set_current_line(&self, origin: u64) {
        match origin {
            u64::MAX => self.ended_body.set(true),
            END_OF_HTML => self.ended_html.set(true),
            _ => self.pending.set(usize::try_from(origin).unwrap_or(0)),
        }
    }

    fn elem_name<'a>(&'a self, target: &'a usize) -> Name {
        let nodes: Ref<'_, Vec<Node>> = self.nodes.borrow();
        match &nodes[*target].data {
            Data::Element { name, .. } => Name(name.ns.clone(), name.local.clone()),
            _ => Name(Namespace::from(""), LocalName::from("")),
        }
    }

    fn create_element(&self, name: QualName, attrs: Vec<Attribute>, flags: ElementFlags) -> usize {
        self.elements.set(self.elements.get() + 1);
        let attrs: Vec<Attr> = attrs.iter().map(attr).collect();
        let size: usize = attrs.iter().map(|a| units(&a.name) + units(&a.value)).sum();
        match self.attribute_chars.get().checked_sub(size) {
            Some(left) => self.attribute_chars.set(left),
            None => self.refused.set(true),
        }
        if self.elements.get() > MAX_ELEMENTS {
            self.refused.set(true);
        }
        let origin = self.pending.take();
        let loc = origin
            .checked_sub(1)
            .and_then(|i| self.origins.borrow().get(i).cloned());
        let content = flags.template.then(|| self.add(Data::Fragment, None));
        let integration_point = flags.mathml_annotation_xml_integration_point;
        self.add(
            Data::Element {
                name,
                attrs,
                content,
                integration_point,
            },
            loc,
        )
    }

    fn create_comment(&self, text: StrTendril) -> usize {
        let loc = self.comment.take().map(|(start, end)| Loc {
            start,
            start_end: end,
            end,
            ..Loc::default()
        });
        self.add(Data::Comment(text.to_string()), loc)
    }
    fn create_pi(&self, _: StrTendril, data: StrTendril) -> usize {
        self.add(Data::Comment(data.to_string()), None)
    }

    fn append(&self, parent: &usize, child: NodeOrText<usize>) {
        let end = self.nodes.borrow()[*parent].children.len();
        self.place(*parent, end, child);
    }

    fn append_before_sibling(&self, sibling: &usize, child: NodeOrText<usize>) {
        self.fostered.set(self.fostered.get() + 1);
        if self.fostered.get() > MAX_FOSTERED {
            self.refused.set(true);
        }
        let found = {
            let nodes = self.nodes.borrow();
            nodes[*sibling].parent.map(|p| {
                (
                    p,
                    nodes[p]
                        .children
                        .iter()
                        .rposition(|c| c == sibling)
                        .unwrap_or(0),
                )
            })
        };
        if let Some((parent, at)) = found {
            self.place(parent, at, child);
        }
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
            self.append(previous, child);
        }
    }

    fn append_doctype_to_document(&self, name: StrTendril, _: StrTendril, _: StrTendril) {
        let node = self.add(Data::Doctype(name.to_string()), None);
        self.append(&0, NodeOrText::AppendNode(node));
    }

    fn pop(&self, node: &usize) {
        self.close(*node);
    }

    fn get_template_contents(&self, target: &usize) -> usize {
        match &self.nodes.borrow()[*target].data {
            Data::Element {
                content: Some(content),
                ..
            } => *content,
            _ => *target,
        }
    }
    fn same_node(&self, x: &usize, y: &usize) -> bool {
        x == y
    }

    fn add_attrs_if_missing(&self, target: &usize, extra: Vec<Attribute>) {
        let mut nodes = self.nodes.borrow_mut();
        if let Data::Element { attrs, .. } = &mut nodes[*target].data {
            let known: HashSet<String> = attrs.iter().map(|a| a.name.clone()).collect();
            attrs.extend(extra.iter().map(attr).filter(|a| !known.contains(&a.name)));
        }
    }

    fn remove_from_parent(&self, target: &usize) {
        self.detach(*target);
    }

    fn reparent_children(&self, node: &usize, new_parent: &usize) {
        let mut nodes = self.nodes.borrow_mut();
        let moved = std::mem::take(&mut nodes[*node].children);
        for &child in &moved {
            nodes[child].parent = Some(*new_parent);
        }
        nodes[*new_parent].children.extend(moved);
    }

    fn is_mathml_annotation_xml_integration_point(&self, handle: &usize) -> bool {
        matches!(
            &self.nodes.borrow()[*handle].data,
            Data::Element {
                integration_point: true,
                ..
            }
        )
    }

    fn allow_declarative_shadow_roots(&self, _: &usize) -> bool {
        false
    }
}
