//! Moving, duplicating and deleting the slides of a deck (`slide-operations.ts`). Each change is spliced over
//! the stretches of the source that write the slides, so everything else stays byte for byte, and the result is
//! read again: it has to hold the slides that were asked for, each as it was written, or nothing is applied.

use std::collections::HashSet;

use serde::Deserialize;

use crate::checks::{refuse, Code, PatchError};
use crate::deck::{read_deck, spliced, Slide, MAX_SLIDES};
use crate::dom::ROOT;
use crate::ids::ID_ATTRIBUTE;
use crate::js::{self, regex};
use crate::parse::parse_document;
use crate::patch::{blank_line, indent_of};

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Operation {
    /// `to` is the place it ends up in, from 1.
    Move {
        slide_id: String,
        to: usize,
    },
    Duplicate {
        slide_id: String,
    },
    Delete {
        slide_id: String,
    },
}

impl Operation {
    fn slide_id(&self) -> &str {
        match self {
            Operation::Move { slide_id, .. }
            | Operation::Duplicate { slide_id }
            | Operation::Delete { slide_id } => slide_id,
        }
    }
}

#[derive(Debug)]
pub struct Change {
    pub source: String,
    /// The slide the operation was about, as it ended up: the copy, for a duplicate.
    pub slide: Slide,
    /// Its place, from 1.
    pub number: usize,
}

/// The slide as written, with `id` for its own and without the element ids.
fn copy_of(source: &str, slide: &Slide, id: &str) -> Result<String, PatchError> {
    let document = parse_document(source)?;
    let mut edits = Vec::new();
    for at in document.descendants(ROOT) {
        let Some(loc) = &document.nodes[at].loc else {
            continue;
        };
        if document.tag(at).is_none() || loc.start < slide.start || loc.start >= slide.end {
            continue;
        }
        if let Some((start, end)) = loc.attr(ID_ATTRIBUTE) {
            // With the space before it.
            let space = source[..start]
                .chars()
                .next_back()
                .filter(|&c| js::space(c))
                .map_or(0, char::len_utf8);
            edits.push((
                start - space - slide.start,
                end - slide.start,
                String::new(),
            ));
        }
        if let Some((start, end)) = loc.attr("id").filter(|_| loc.start == slide.start) {
            edits.push((
                start - slide.start,
                end - slide.start,
                format!("id=\"{id}\""),
            ));
        }
    }
    Ok(spliced(&source[slide.start..slide.end], &mut edits))
}

fn free_id(slides: &[Slide], from: &str) -> String {
    let taken: HashSet<&str> = slides.iter().map(|s| s.id.as_str()).collect();
    let from = js::head(from, 50);
    let mut id = format!("{from}-copia");
    let mut n = 1;
    while taken.contains(id.as_str()) {
        n += 1;
        id = format!("{from}-copia{n}");
    }
    id
}

regex!(
    ID_WRITTEN,
    r#"\s(?:data-cn-id|id)=(?:"[^"]*"|'[^']*'|[^\s>]+)"#
);
regex!(CLOSED, r"(?i-u:</section)\s*>\z");

/// What a slide says, whatever its ids are.
fn written(source: &str, slide: &Slide) -> String {
    ID_WRITTEN
        .replace_all(&source[slide.start..slide.end], "")
        .into_owned()
}

struct Plan<'s> {
    source: String,
    /// The slides the result must hold: the id of each, and the slide of the original it is written as.
    expected: Vec<(String, &'s Slide)>,
    about: String,
}

fn plan<'s>(
    source: &str,
    slides: &'s [Slide],
    at: usize,
    operation: &Operation,
) -> Result<Plan<'s>, PatchError> {
    let target = &slides[at];
    let mut same: Vec<(String, &Slide)> = slides.iter().map(|s| (s.id.clone(), s)).collect();
    match operation {
        Operation::Move { to, .. } => {
            if *to == 0 || *to > slides.len() {
                return refuse(
                    Code::InvalidTarget,
                    format!("the deck has {} slides", slides.len()),
                );
            }
            let moved = same.remove(at);
            same.insert(to - 1, moved);
            // The slides change places; what is between the places stays where it is.
            let mut edits: Vec<_> = slides
                .iter()
                .zip(&same)
                .map(|(slot, (_, from))| {
                    (
                        slot.start,
                        slot.end,
                        source[from.start..from.end].to_owned(),
                    )
                })
                .collect();
            Ok(Plan {
                source: spliced(source, &mut edits),
                expected: same,
                about: target.id.clone(),
            })
        }
        Operation::Delete { .. } => {
            if slides.len() == 1 {
                return refuse(Code::LastElement, "a deck keeps at least one slide");
            }
            let whole = match (
                indent_of(source, target.start),
                blank_line(source, target.end),
            ) {
                (Some(indent), Some(length)) => (target.start - indent.len(), target.end + length),
                _ => (target.start, target.end),
            };
            same.remove(at);
            Ok(Plan {
                source: spliced(source, &mut [(whole.0, whole.1, String::new())]),
                expected: same,
                about: target.id.clone(),
            })
        }
        Operation::Duplicate { .. } => {
            if slides.len() >= MAX_SLIDES {
                return refuse(
                    Code::InvalidTarget,
                    format!("a deck has at most {MAX_SLIDES} slides"),
                );
            }
            let id = free_id(slides, &target.id);
            let newline = if source.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let line = indent_of(source, target.start)
                .map_or(String::new(), |indent| format!("{newline}{indent}"));
            let copy = format!("{line}{}", copy_of(source, target, &id)?);
            same.insert(at + 1, (id.clone(), target));
            Ok(Plan {
                source: spliced(source, &mut [(target.end, target.end, copy)]),
                expected: same,
                about: id,
            })
        }
    }
}

/// The deck with `operation` applied.
///
/// # Errors
/// [`PatchError`] when the change cannot be done cleanly; nothing is changed then.
pub fn apply_operation(source: &str, operation: &Operation) -> Result<Change, PatchError> {
    let slides = read_deck(source)?;
    let id = operation.slide_id();
    let Some(at) = slides.iter().position(|s| s.id == id) else {
        return refuse(Code::ElementNotFound, format!("no slide \"{id}\""));
    };
    if slides.iter().map(|s| &s.id).collect::<HashSet<_>>().len() != slides.len() {
        return refuse(
            Code::AmbiguousId,
            "two slides have the same id; fix that first",
        );
    }
    // The parser ends an unclosed slide past what closes the page: cutting there would take that too.
    if slides
        .iter()
        .any(|s| !CLOSED.is_match(&source[s.start..s.end]))
    {
        return refuse(
            Code::UnsafeSource,
            "a slide is missing its </section>; close it first",
        );
    }
    let result = plan(source, &slides, at, operation)?;
    let mut read = read_deck(&result.source)?;
    let asked = read.len() == result.expected.len()
        && read.iter().zip(&result.expected).all(|(slide, (id, was))| {
            &slide.id == id && written(&result.source, slide) == written(source, was)
        });
    if !asked {
        return refuse(
            Code::UnsafeSource,
            "that change would not be read as asked; edit the source instead",
        );
    }
    let found = read.iter().position(|s| s.id == result.about);
    // A deleted slide is told as it was.
    let (slide, number) = match found {
        Some(number) => (read.swap_remove(number), number + 1),
        None => (slides[at].clone(), at + 1),
    };
    Ok(Change {
        source: result.source,
        slide,
        number,
    })
}
