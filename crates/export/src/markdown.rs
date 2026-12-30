//! Port of `export/markdown.ts`: the document as its published Markdown view, without front matter, followed
//! by the designs that illustrate it.

use std::sync::LazyLock;

use regex::Regex;

use crate::export::{file_name, Exported};

#[derive(Debug, Clone)]
pub struct MarkdownDocument {
    pub title: String,
    pub markdown: String,
}

#[derive(Debug, Clone)]
pub struct MarkdownDesign {
    pub title: String,
    pub kind: String,
    pub section_anchor: Option<String>,
    pub revision: u32,
    pub files: Vec<String>,
}

/// What JavaScript's `\s` and `trim` take as space.
fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// One line of plain text: nothing in it opens a heading, a link, code or a tag.
fn inline(text: &str) -> String {
    static SPECIAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\\`*_\[\]<>#|]").expect("a constant pattern"));
    let line = text
        .split(is_space)
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    SPECIAL.replace_all(&line, r"\$0").into_owned()
}

fn entry(design: &MarkdownDesign) -> String {
    static ANCHOR: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[`\s]+").expect("a constant pattern"));
    let section = design
        .section_anchor
        .as_deref()
        .filter(|anchor| !anchor.is_empty())
        .map_or_else(String::new, |anchor| {
            format!(", sección `{}`", ANCHOR.replace_all(anchor, "-"))
        });
    let files: Vec<String> = design.files.iter().map(|f| format!("`{f}`")).collect();
    let list = if files.is_empty() {
        String::new()
    } else {
        format!(": {}", files.join(", "))
    };
    format!(
        "- {} ({}, revisión {}{section}){list}",
        inline(&design.title),
        design.kind,
        design.revision
    )
}

/// The export of a document. The caller has already found its published version and its designs.
#[must_use]
pub fn markdown(document: &MarkdownDocument, designs: &[MarkdownDesign]) -> Exported {
    static FRONT_MATTER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^---\r?\n(?s:.)*?\r?\n---[ \t]*(\r?\n|$)").expect("a constant pattern")
    });
    let without = FRONT_MATTER.replace(&document.markdown, "");
    let mut body = without.trim_matches(is_space).to_owned();
    if body.is_empty() {
        body = format!("# {}", inline(&document.title));
    }
    let list: Vec<String> = designs.iter().map(entry).collect();
    let content = format!("{body}\n\n## Diseños asociados\n\n{}\n", list.join("\n"));
    Exported {
        file_name: file_name(&document.title, "md", ""),
        media_type: "text/markdown; charset=utf-8",
        content: content.into_bytes(),
        notes: Vec::new(),
    }
}
