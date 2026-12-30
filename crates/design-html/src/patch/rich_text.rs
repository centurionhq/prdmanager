//! The text of an element with format inside it (`rich-text.ts`). The app gives stretches of text and what they
//! are; the markup is written here, escaped. An element is only written again when all it holds is that same
//! format, so that nothing else is lost.

use super::text::opening;
use super::{Edit, Screen, TextRun};
use crate::checks::{
    assert_style_value, assert_url, declarations, escape_attribute, escape_text, is_url_inside,
    refuse, Code, PatchError,
};
use crate::dom::{Attr, HTML};
use crate::ids::{SourceElement, ID_ATTRIBUTE};
use crate::js::{self, regex};
use crate::parse::parse_fragment;
use crate::sanitize::has;

/// Where a person writes text.
const TEXT_HOLDERS: &str =
    "p h1 h2 h3 h4 h5 h6 li a span div button label td th blockquote figcaption small strong em b i u";
const PLAIN_FORMAT: &str = "b strong i em u br";

regex!(COLOR_ONLY, r"\A(?i-u:color)\s*:[^;]*;?\z");

impl Screen<'_> {
    /// Whether writing the text again would keep everything this node says.
    fn is_inline_format(&self, node: usize) -> Result<bool, PatchError> {
        if self.document.text(node).is_some() {
            return Ok(true);
        }
        let Some(element) = self.document.element(node) else {
            return Ok(false);
        };
        for &child in &self.document.nodes[node].children {
            if !self.is_inline_format(child)? {
                return Ok(false);
            }
        }
        let attrs: Vec<&Attr> = element
            .attrs
            .iter()
            .filter(|a| a.name != ID_ATTRIBUTE)
            .collect();
        if has(PLAIN_FORMAT, element.tag) {
            return Ok(attrs.is_empty());
        }
        let [only] = attrs[..] else { return Ok(false) };
        if element.tag == "a" {
            return Ok(only.name == "href" && is_url_inside(&only.value, false));
        }
        Ok(element.tag == "span"
            && only.name == "style"
            && COLOR_ONLY.is_match(js::trim(&only.value))
            && declarations(&only.value)?.len() == 1)
    }

    /// The new content of the element, once it is known that what it has can be written again.
    fn rich_content(&self, target: &SourceElement, runs: &[TextRun]) -> Result<String, PatchError> {
        let tag = target.tag.as_str();
        if self.namespace(target.node) != HTML || !has(TEXT_HOLDERS, tag) {
            return refuse(
                Code::WrongElement,
                format!("<{tag}> holds no text to format"),
            );
        }
        for &child in &self.document.nodes[target.node].children {
            if !self.is_inline_format(child)? {
                return refuse(Code::NestedMarkup, "it holds more than inline format (a class, an image or other structure): format the whole element instead, so that nothing is lost");
            }
        }
        if runs.iter().any(|run| run.href.is_some()) {
            let mut up = Some(target.node);
            while let Some(node) = up {
                if let Some(tag @ ("a" | "button")) = self.document.tag(node) {
                    return refuse(
                        Code::InvalidValue,
                        format!("a link cannot go inside a <{tag}>"),
                    );
                }
                up = self.document.nodes[node].parent;
            }
        }
        write_runs(runs)
    }

    pub(super) fn set_rich_text(
        &mut self,
        target: &SourceElement,
        runs: &[TextRun],
    ) -> Result<Edit, PatchError> {
        let content = self.rich_content(target, runs)?;
        let start = target.loc.start_end;
        let end = self.document.nodes[target.node]
            .loc
            .as_ref()
            .and_then(|l| l.end_tag)
            .map_or_else(|| self.extent(target).end, |(start, _)| start);
        let ns = self.namespace(target.node).to_owned();
        let (fragment, root) = parse_fragment(&content, &ns, &target.tag)?;
        let children = fragment.nodes[root]
            .children
            .iter()
            .map(|&child| self.document.graft(&fragment, child))
            .collect();
        self.document.set_children(target.node, children);
        Ok(Edit {
            start,
            end,
            text: format!("{}{content}", opening(target, start, &content)),
        })
    }
}

/// One stretch, without its link. A `\n` is a line break.
fn write_run(run: &TextRun) -> Result<String, PatchError> {
    if let Some(color) = &run.color {
        assert_style_value(color)?;
    }
    let text = run.text.replace("\r\n", "\n").replace('\r', "\n");
    let mut written = text
        .split('\n')
        .map(escape_text)
        .collect::<Vec<_>>()
        .join("<br>");
    for (wanted, tag) in [(run.underline, "u"), (run.italic, "i"), (run.bold, "b")] {
        if wanted {
            written = format!("<{tag}>{written}</{tag}>");
        }
    }
    Ok(match &run.color {
        Some(color) => format!(
            "<span style=\"color: {}\">{written}</span>",
            escape_attribute(color)
        ),
        None => written,
    })
}

/// The markup of the stretches; those that follow each other to one destination share one link.
fn write_runs(runs: &[TextRun]) -> Result<String, PatchError> {
    let mut written = String::new();
    for group in runs.chunk_by(|a, b| a.href == b.href) {
        let mut inside = String::new();
        for run in group {
            inside.push_str(&write_run(run)?);
        }
        match group.first().and_then(|run| run.href.as_deref()) {
            None => written.push_str(&inside),
            Some(href) => {
                assert_url(href, false)?;
                written.push_str(&format!(
                    "<a href=\"{}\">{inside}</a>",
                    escape_attribute(href)
                ));
            }
        }
    }
    Ok(written)
}
