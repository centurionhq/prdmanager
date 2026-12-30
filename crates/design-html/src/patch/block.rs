//! Turning a block of text into another (`block.ts`): paragraph, title or list. The content goes over as it is
//! written; a list takes a line of the block per item and gives them back the same way.

use html5ever::{LocalName, QualName};

use super::{Block, Edit, Screen};
use crate::checks::{escape_attribute, refuse, Code, PatchError};
use crate::dom::{Data, HTML};
use crate::ids::{SourceElement, ID_ATTRIBUTE};
use crate::js;
use crate::sanitize::has;

const BLOCKS: &str = "p h1 h2 h3 h4 h5 h6 ul ol";
/// What a line of text may hold and still be one.
const INLINE: &str =
    "a span b strong i em u s br small mark code sub sup img abbr time del ins q cite kbd";

fn is_list(tag: &str) -> bool {
    tag == "ul" || tag == "ol"
}

fn name(tag: &str) -> QualName {
    QualName::new(None, HTML.into(), LocalName::from(tag))
}

/// The new content, as source and as the tree has to read it.
struct Content {
    source: String,
    children: Vec<usize>,
}

impl Screen<'_> {
    fn is_inline(&self, node: usize) -> bool {
        self.document.text(node).is_some()
            || (self.document.tag(node).is_some_and(|tag| has(INLINE, tag))
                && self.document.nodes[node]
                    .children
                    .iter()
                    .all(|&c| self.is_inline(c)))
    }

    fn new_element(&mut self, tag: &str, children: Vec<usize>) -> usize {
        let element = self.document.add(Data::Element {
            name: name(tag),
            attrs: Vec::new(),
            content: None,
            integration_point: false,
        });
        self.document.set_children(element, children);
        element
    }

    /// The stretch of the source between an element's tags.
    fn written(&self, node: usize) -> Result<&str, PatchError> {
        let Some(loc) = &self.document.nodes[node].loc else {
            return refuse(Code::UnsafeSource, super::NOT_AS_ASKED);
        };
        let end = loc
            .end_tag
            .map_or_else(|| self.end_of(node), |(start, _)| start);
        Ok(self.source.get(loc.start_end..end).unwrap_or(""))
    }

    fn lines_to_list(
        &mut self,
        target: &SourceElement,
        start: usize,
        end: usize,
    ) -> Result<Content, PatchError> {
        let children = self.document.nodes[target.node].children.clone();
        if !children.iter().all(|&c| self.is_inline(c)) {
            return refuse(Code::NestedMarkup, "only lines of text can become a list");
        }
        let mut lines = Vec::new();
        let mut items = vec![Vec::new()];
        let mut from = start;
        for child in children {
            if self.document.tag(child) == Some("br") {
                let Some(loc) = &self.document.nodes[child].loc else {
                    return refuse(Code::UnsafeSource, super::NOT_AS_ASKED);
                };
                lines.push(self.source.get(from..loc.start).unwrap_or(""));
                from = loc.start_end;
                items.push(Vec::new());
            } else if let Some(item) = items.last_mut() {
                item.push(child);
            }
        }
        lines.push(self.source.get(from..end).unwrap_or(""));
        let source = lines
            .iter()
            .map(|line| format!("<li>{line}</li>"))
            .collect();
        let children = items
            .into_iter()
            .map(|item| self.new_element("li", item))
            .collect();
        Ok(Content { source, children })
    }

    /// The items of a list that can be joined into one block without losing anything.
    fn items_of(&self, list: usize) -> Result<Vec<usize>, PatchError> {
        let items: Vec<usize> = self.document.nodes[list]
            .children
            .iter()
            .copied()
            .filter(|&c| {
                !self
                    .document
                    .text(c)
                    .is_some_and(|t| js::trim(t).is_empty())
            })
            .collect();
        let plain = |&item: &usize| {
            self.document.tag(item) == Some("li")
                && self
                    .document
                    .attrs(item)
                    .iter()
                    .all(|a| a.name == ID_ATTRIBUTE)
                && self.document.nodes[item]
                    .children
                    .iter()
                    .all(|&c| self.is_inline(c))
        };
        if !items.iter().all(plain) {
            return refuse(Code::NestedMarkup, "the list holds more than lines of text (a class, another list or other structure), which a block would lose");
        }
        Ok(items)
    }

    fn list_to_lines(&mut self, target: &SourceElement) -> Result<Content, PatchError> {
        let items = self.items_of(target.node)?;
        let mut lines = Vec::new();
        for &item in &items {
            lines.push(js::trim(self.written(item)?).to_owned());
        }
        let mut children = Vec::new();
        for (at, &item) in items.iter().enumerate() {
            if at > 0 {
                children.push(self.new_element("br", Vec::new()));
            }
            children.extend_from_slice(&self.document.nodes[item].children);
        }
        Ok(Content {
            source: lines.join("<br>"),
            children,
        })
    }

    /// Its tags change, and its content only between text and list.
    pub(super) fn set_block(
        &mut self,
        target: &SourceElement,
        block: Block,
    ) -> Result<Edit, PatchError> {
        let tag = target.tag.as_str();
        let start = target.loc.start_end;
        let end = self.document.nodes[target.node]
            .loc
            .as_ref()
            .and_then(|l| l.end_tag)
            .map_or_else(|| self.extent(target).end, |(start, _)| start);
        if !has(BLOCKS, tag) {
            return refuse(
                Code::WrongElement,
                format!("<{tag}> is not a paragraph, a title or a list"),
            );
        }
        let content = if is_list(tag) == is_list(block.tag()) {
            Content {
                source: self.source.get(start..end).unwrap_or("").to_owned(),
                children: self.document.nodes[target.node].children.clone(),
            }
        } else if is_list(block.tag()) {
            self.lines_to_list(target, start, end)?
        } else {
            self.list_to_lines(target)?
        };
        let attributes: String = self
            .document
            .attrs(target.node)
            .iter()
            .map(|a| format!(" {}=\"{}\"", a.name, escape_attribute(&a.value)))
            .collect();
        if let Data::Element { name: written, .. } = &mut self.document.nodes[target.node].data {
            *written = name(block.tag());
        }
        self.document.set_children(target.node, content.children);
        let tag = block.tag();
        Ok(Edit {
            start: target.loc.start,
            end: self.extent(target).end,
            text: format!("<{tag}{attributes}>{}</{tag}>", content.source),
        })
    }
}
