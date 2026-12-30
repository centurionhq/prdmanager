//! The changes made to a design by hand, applied to its source (`source-patches.ts`). Each change is spliced
//! over the part of the source it is about, and then checked by parsing the result: it has to mean exactly the
//! change that was asked, or nothing is applied. What comes out is a source like any other: it is sanitized
//! before it is shown.

mod attributes;
mod block;
mod extent;
mod replace;
mod rich_text;
mod structure;
mod text;

pub(crate) use extent::{blank_line, indent_of};

use serde::Deserialize;
use serde_json::{Map, Value};

use crate::checks::{refuse, Code, PatchError};
use crate::dom::{Document, ROOT};
use crate::ids::{index_elements, random_id, SourceElement};
use crate::js::{self, regex};
use crate::parse::parse_document;
use crate::serialize::inner;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Position {
    Before,
    After,
    Inside,
}

/// What a block of text can be turned into.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Block {
    P,
    H1,
    H2,
    H3,
    H4,
    Ul,
    Ol,
}

impl Block {
    fn tag(self) -> &'static str {
        match self {
            Block::P => "p",
            Block::H1 => "h1",
            Block::H2 => "h2",
            Block::H3 => "h3",
            Block::H4 => "h4",
            Block::Ul => "ul",
            Block::Ol => "ol",
        }
    }
}

/// A stretch of text and the format it has: text, never markup.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextRun {
    pub text: String,
    #[serde(default)]
    pub bold: bool,
    #[serde(default)]
    pub italic: bool,
    #[serde(default)]
    pub underline: bool,
    pub color: Option<String>,
    pub href: Option<String>,
}

/// The closed set of operations; each names an element by its `data-cn-id`. The limits of the request
/// (`design-patch.ts`: lengths and counts) are for whoever reads it to check.
#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Patch {
    SetText {
        id: String,
        value: String,
    },
    SetLink {
        id: String,
        href: String,
        text: Option<String>,
    },
    SetImage {
        id: String,
        src: String,
        alt: String,
    },
    /// `""` removes the declaration.
    SetStyle {
        id: String,
        styles: Map<String, Value>,
    },
    /// `null` removes the attribute.
    SetAttributes {
        id: String,
        attributes: Map<String, Value>,
    },
    Remove {
        id: String,
    },
    Move {
        id: String,
        target_id: String,
        position: Position,
    },
    /// The one operation that takes HTML: a single element, checked before it goes in.
    ReplaceElement {
        id: String,
        html: String,
    },
    SetRichText {
        id: String,
        runs: Vec<TextRun>,
    },
    SetBlock {
        id: String,
        block: Block,
    },
}

impl Patch {
    fn id(&self) -> &str {
        match self {
            Patch::SetText { id, .. }
            | Patch::SetLink { id, .. }
            | Patch::SetImage { id, .. }
            | Patch::SetStyle { id, .. }
            | Patch::SetAttributes { id, .. }
            | Patch::Remove { id }
            | Patch::Move { id, .. }
            | Patch::ReplaceElement { id, .. }
            | Patch::SetRichText { id, .. }
            | Patch::SetBlock { id, .. } => id,
        }
    }
}

/// A replacement of `source[start..end]`.
struct Edit {
    start: usize,
    end: usize,
    text: String,
}

/// A screen being changed: the source, and its tree, changed the same way to check the result against.
struct Screen<'a> {
    source: &'a str,
    document: Document,
}

fn find<'e>(elements: &'e [SourceElement], id: &str) -> Result<&'e SourceElement, PatchError> {
    let mut found = elements.iter().filter(|e| e.id.as_deref() == Some(id));
    match (found.next(), found.next()) {
        (Some(element), None) => Ok(element),
        (Some(_), Some(_)) => refuse(
            Code::AmbiguousId,
            format!("more than one element is \"{id}\""),
        ),
        _ => refuse(Code::ElementNotFound, format!("no element \"{id}\"")),
    }
}

impl Screen<'_> {
    fn plan(
        &mut self,
        target: &SourceElement,
        elements: &[SourceElement],
        patch: &Patch,
        create: &mut dyn FnMut() -> String,
    ) -> Result<Vec<Edit>, PatchError> {
        match patch {
            Patch::SetText { value, .. } => Ok(vec![self.set_text(target, value)?]),
            Patch::SetLink { href, text, .. } => self.set_link(target, href, text.as_deref()),
            Patch::SetImage { src, alt, .. } => Ok(vec![self.set_image(target, src, alt)?]),
            Patch::SetStyle { styles, .. } => Ok(vec![self.set_style(target, styles)?]),
            Patch::SetAttributes { attributes, .. } => {
                Ok(vec![self.set_attributes(target, attributes)?])
            }
            Patch::Remove { .. } => Ok(vec![self.remove(target)?]),
            Patch::Move {
                id,
                target_id,
                position,
            } => {
                if id == target_id {
                    return refuse(Code::InvalidTarget, "an element cannot go next to itself");
                }
                self.relocate(target, find(elements, target_id)?, *position)
            }
            Patch::ReplaceElement { html, .. } => Ok(vec![self.replace(target, html, create)?]),
            Patch::SetRichText { runs, .. } => Ok(vec![self.set_rich_text(target, runs)?]),
            Patch::SetBlock { block, .. } => {
                if target.tag == block.tag() {
                    Ok(Vec::new())
                } else {
                    Ok(vec![self.set_block(target, *block)?])
                }
            }
        }
    }
}

regex!(AROUND_BRACKET, " ?([<>]) ?");

/// What a tree says, leaving out how the space between things is written.
fn meaning(document: &Document) -> String {
    let collapsed = js::collapse(&inner(document, ROOT));
    AROUND_BRACKET.replace_all(&collapsed, "$1").into_owned()
}

/// The source with `patch` applied.
///
/// # Errors
/// [`PatchError`] when the change cannot be done cleanly; nothing is changed then.
pub fn apply_patch(source: &str, patch: &Patch) -> Result<String, PatchError> {
    apply_patch_with(source, patch, &mut random_id)
}

/// [`apply_patch`] with the ids `create` makes for the elements a replacement brings.
///
/// # Errors
/// As [`apply_patch`].
pub fn apply_patch_with(
    source: &str,
    patch: &Patch,
    create: &mut dyn FnMut() -> String,
) -> Result<String, PatchError> {
    let (document, elements) = index_elements(source)?;
    let target = find(&elements, patch.id())?;
    let mut screen = Screen { source, document };
    let mut edits = screen.plan(target, &elements, patch, create)?;
    // From the end; where two start at the same place, what is taken away goes before what is put in.
    edits.sort_by(|a, b| b.start.cmp(&a.start).then(b.end.cmp(&a.end)));
    let mut result = source.to_owned();
    for edit in edits {
        let start = edit.start.min(result.len());
        let end = edit.end.clamp(start, result.len());
        if !result.is_char_boundary(start) || !result.is_char_boundary(end) {
            return refuse(Code::UnsafeSource, NOT_AS_ASKED);
        }
        result.replace_range(start..end, &edit.text);
    }
    if meaning(&parse_document(&result)?) != meaning(&screen.document) {
        return refuse(Code::UnsafeSource, NOT_AS_ASKED);
    }
    Ok(result)
}

const NOT_AS_ASKED: &str = "that change would not be read as asked; edit the source instead";

/// The one element an id names.
#[derive(Debug)]
pub struct Located {
    pub document: Document,
    /// Its node in `document`.
    pub node: usize,
    /// The stretch of the source that writes it.
    pub html: String,
}

/// # Errors
/// [`PatchError`] when there is no such element, more than one, or the screen is too complex.
pub fn locate_element(source: &str, id: &str) -> Result<Located, PatchError> {
    let (document, elements) = index_elements(source)?;
    let target = find(&elements, id)?;
    let screen = Screen { source, document };
    let extent = screen.extent(target);
    Ok(Located {
        html: source[extent.start..extent.end].to_owned(),
        node: target.node,
        document: screen.document,
    })
}
