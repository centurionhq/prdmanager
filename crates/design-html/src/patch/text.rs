//! Replacing the one piece of text an element shows, keeping the space around it.

use super::extent::is_void;
use super::{Edit, Screen};
use crate::checks::{assert_text, escape_text, refuse, Code, PatchError};
use crate::dom::{Data, HTML};
use crate::ids::SourceElement;
use crate::js;

pub(super) const NOT_TEXT: [&str; 3] = ["script", "style", "template"];

/// The parser drops a newline written right after `<pre>` or `<textarea>`: one more keeps the one asked for.
pub(super) fn opening(target: &SourceElement, at: usize, content: &str) -> &'static str {
    let dropped = (target.tag == "pre" || target.tag == "textarea")
        && at == target.loc.start_end
        && content.starts_with(['\r', '\n']);
    if dropped {
        "\n"
    } else {
        ""
    }
}

impl Screen<'_> {
    fn text_nodes(&self, node: usize, found: &mut Vec<usize>) {
        for &child in &self.document.nodes[node].children {
            if let Some(value) = self.document.text(child) {
                if !js::trim(value).is_empty() {
                    found.push(child);
                }
            } else if self
                .document
                .tag(child)
                .is_some_and(|tag| !NOT_TEXT.contains(&tag))
            {
                self.text_nodes(child, found);
            }
        }
    }

    /// The first text the element shows, without the space around it.
    pub(super) fn first_text(&self, node: usize) -> Option<&str> {
        let mut texts = Vec::new();
        self.text_nodes(node, &mut texts);
        texts
            .first()
            .and_then(|&at| self.document.text(at))
            .map(js::trim)
    }

    pub(super) fn set_text(
        &mut self,
        target: &SourceElement,
        value: &str,
    ) -> Result<Edit, PatchError> {
        assert_text(value)?;
        let tag = target.tag.as_str();
        if NOT_TEXT.contains(&tag) || is_void(tag) || self.namespace(target.node) != HTML {
            return refuse(Code::WrongElement, format!("<{tag}> holds no text"));
        }
        let mut texts = Vec::new();
        self.text_nodes(target.node, &mut texts);
        let children = &self.document.nodes[target.node].children;
        let has_elements = children.iter().any(|&c| self.document.tag(c).is_some());
        if texts.len() > 1 || (texts.is_empty() && has_elements) {
            return refuse(
                Code::NestedMarkup,
                "the text is spread over nested elements; edit them one by one",
            );
        }
        let first = children
            .iter()
            .copied()
            .find(|&c| self.document.text(c).is_some());
        let Some(node) = texts.first().copied().or(first) else {
            let node = self.document.add(Data::Text(value.to_owned()));
            self.document.set_children(target.node, vec![node]);
            let at = target.loc.start_end;
            return Ok(Edit {
                start: at,
                end: at,
                text: format!("{}{}", opening(target, at, value), escape_text(value)),
            });
        };
        let Some(loc) = self.document.nodes[node].loc.clone() else {
            return refuse(Code::UnsafeSource, super::NOT_AS_ASKED);
        };
        let written = &self.source[loc.start..loc.end];
        let (before, after) = if texts.is_empty() {
            ("", "")
        } else {
            (
                &written[..written.len() - written.trim_start_matches(js::space).len()],
                &written[written.trim_end_matches(js::space).len()..],
            )
        };
        self.document.nodes[node].data = Data::Text(format!("{before}{value}{after}"));
        Ok(Edit {
            start: loc.start,
            end: loc.end,
            text: format!(
                "{}{before}{}{after}",
                opening(target, loc.start, &format!("{before}{value}")),
                escape_text(value)
            ),
        })
    }
}
