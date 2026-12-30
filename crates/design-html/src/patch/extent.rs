//! An element as a stretch of the source.

use super::{Edit, Screen};
use crate::dom::HTML;
use crate::ids::{name_end, SourceElement};
use crate::js;

/// The list of `source-patches.ts`, shorter than the serializer's.
const VOID: [&str; 13] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track",
    "wbr",
];

pub(super) fn is_void(tag: &str) -> bool {
    VOID.contains(&tag)
}

pub(super) struct Extent {
    pub start: usize,
    pub end: usize,
    /// The end tag it is missing.
    pub closing: String,
}

/// The indentation of `at`, when nothing else is before it on its line.
pub(crate) fn indent_of(source: &str, at: usize) -> Option<&str> {
    let line = source[..at].rfind('\n').map_or(0, |i| i + 1);
    let before = &source[line..at];
    before
        .bytes()
        .all(|b| b == b' ' || b == b'\t')
        .then_some(before)
}

/// How long the rest of the line at `at` is, newline included, when it is blank.
pub(crate) fn blank_line(source: &str, at: usize) -> Option<usize> {
    let rest = &source[at..];
    let after = rest.trim_start_matches([' ', '\t']);
    after
        .strip_prefix('\n')
        .or_else(|| after.strip_prefix("\r\n"))
        .map(|left| rest.len() - left.len())
}

impl Screen<'_> {
    pub(super) fn namespace(&self, node: usize) -> &str {
        self.document.element(node).map_or("", |e| e.ns)
    }

    pub(super) fn has_end_tag(&self, node: usize) -> bool {
        self.document.nodes[node]
            .loc
            .as_ref()
            .is_some_and(|l| l.end_tag.is_some())
    }

    /// Where the node's source ends, whether or not it was closed there.
    pub(super) fn end_of(&self, node: usize) -> usize {
        let n = &self.document.nodes[node];
        let Some(tag) = self.document.tag(node) else {
            return n.loc.as_ref().map_or(0, |l| l.end);
        };
        if let Some((_, end)) = n.loc.as_ref().and_then(|l| l.end_tag) {
            return end;
        }
        let open = n.loc.as_ref().map_or(0, |l| l.start_end);
        if is_void(tag) {
            return open;
        }
        n.children
            .iter()
            .fold(open, |end, &child| end.max(self.end_of(child)))
    }

    pub(super) fn extent(&self, element: &SourceElement) -> Extent {
        let start = element.loc.start;
        let to = self.end_of(element.node).max(start);
        let end = start + self.source[start..to].trim_end_matches(js::space).len();
        let self_closed = self.namespace(element.node) != HTML
            && self.source[start..element.loc.start_end].ends_with("/>");
        let open = !self.has_end_tag(element.node) && !is_void(&element.tag) && !self_closed;
        let written = &self.source[start..];
        let closing = if open {
            format!("</{}>", &written[1..name_end(written)])
        } else {
            String::new()
        };
        Extent {
            start,
            end,
            closing,
        }
    }

    /// Takes the stretch away, with its whole line if it had it to itself.
    pub(super) fn cut(&self, start: usize, end: usize) -> Edit {
        match (indent_of(self.source, start), blank_line(self.source, end)) {
            (Some(indent), Some(length)) => Edit {
                start: start - indent.len(),
                end: end + length,
                text: String::new(),
            },
            _ => Edit {
                start,
                end,
                text: String::new(),
            },
        }
    }
}
