//! Taking an element away and moving it.

use super::extent::{indent_of, is_void};
use super::{Edit, Position, Screen};
use crate::checks::{refuse, Code, PatchError};
use crate::ids::SourceElement;

pub(super) fn movable(target: &SourceElement) -> Result<(), PatchError> {
    if target.tag == "body" {
        return refuse(Code::RootElement, "the body stays where it is");
    }
    Ok(())
}

impl Screen<'_> {
    pub(super) fn parent_of(&self, node: usize) -> Result<usize, PatchError> {
        self.document.nodes[node]
            .parent
            .map_or_else(|| refuse(Code::UnsafeSource, super::NOT_AS_ASKED), Ok)
    }

    pub(super) fn remove(&mut self, target: &SourceElement) -> Result<Edit, PatchError> {
        movable(target)?;
        let parent = self.parent_of(target.node)?;
        let elements = self.document.nodes[parent]
            .children
            .iter()
            .filter(|&&c| self.document.tag(c).is_some())
            .count();
        if self.document.tag(parent) == Some("body") && elements == 1 {
            return refuse(Code::LastElement, "the screen would be left empty");
        }
        let extent = self.extent(target);
        self.document.detach(target.node);
        Ok(self.cut(extent.start, extent.end))
    }

    pub(super) fn relocate(
        &mut self,
        target: &SourceElement,
        anchor: &SourceElement,
        position: Position,
    ) -> Result<Vec<Edit>, PatchError> {
        movable(target)?;
        let mut up = Some(anchor.node);
        while let Some(node) = up {
            if node == target.node {
                return refuse(Code::InvalidTarget, "an element cannot go inside itself");
            }
            up = self.document.nodes[node].parent;
        }
        let into = position == Position::Inside;
        let nowhere = if into {
            is_void(&anchor.tag)
        } else {
            anchor.tag == "body"
        };
        if nowhere {
            return refuse(Code::InvalidTarget, "nothing can be put there");
        }
        let moved = self.extent(target);
        let chunk = format!("{}{}", &self.source[moved.start..moved.end], moved.closing);
        let to = self.extent(anchor);
        let newline = if self.source.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let line = indent_of(self.source, to.start)
            .map_or(String::new(), |indent| format!("{newline}{indent}"));
        self.document.detach(target.node);
        let parent = if into {
            anchor.node
        } else {
            self.parent_of(anchor.node)?
        };
        let mut siblings = self.document.nodes[parent].children.clone();
        let at = if into {
            siblings.len()
        } else {
            siblings.iter().position(|&c| c == anchor.node).unwrap_or(0)
                + usize::from(position == Position::After)
        };
        siblings.insert(at, target.node);
        self.document.set_children(parent, siblings);
        let (at, text) = match position {
            Position::Before => (to.start, format!("{chunk}{line}")),
            Position::After => (to.end, format!("{}{line}{chunk}", to.closing)),
            Position::Inside => {
                let end_tag = self.document.nodes[anchor.node]
                    .loc
                    .as_ref()
                    .and_then(|l| l.end_tag);
                let tail = if end_tag.is_some() { "" } else { &to.closing };
                (
                    end_tag.map_or(to.end, |(start, _)| start),
                    format!("{chunk}{tail}"),
                )
            }
        };
        let insert = Edit {
            start: at,
            end: at,
            text,
        };
        Ok(vec![self.cut(moved.start, moved.end), insert])
    }
}
