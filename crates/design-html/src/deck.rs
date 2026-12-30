//! Reading and checking a deck's source (`deck.ts`). Like any screen it is untrusted: it is parsed only through
//! the bounded parser.

use std::collections::{HashMap, HashSet};

use crate::dom::{attribute, Document, ROOT};
use crate::js::{self, regex};
use crate::parse::{parse_document, TooComplex};

pub const SLIDE_CLASS: &str = "slide";
pub const NOTES_CLASS: &str = "notes";
pub const MAX_SLIDES: usize = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Slide {
    pub id: String,
    pub title: String,
    pub notes: String,
    /// Where its element is written.
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Issue {
    NoSlides,
    TooManySlides,
    SlideWithoutId,
    DuplicateSlideId,
    MisplacedSlide,
    MisplacedNotes,
}

impl Issue {
    #[must_use]
    pub fn code(self) -> &'static str {
        match self {
            Issue::NoSlides => "no_slides",
            Issue::TooManySlides => "too_many_slides",
            Issue::SlideWithoutId => "slide_without_id",
            Issue::DuplicateSlideId => "duplicate_slide_id",
            Issue::MisplacedSlide => "misplaced_slide",
            Issue::MisplacedNotes => "misplaced_notes",
        }
    }

    #[must_use]
    pub fn message(self) -> String {
        match self {
            Issue::NoSlides => format!(
                "a deck needs at least one <section class=\"{SLIDE_CLASS}\" id=\"…\"> in <body>"
            ),
            Issue::TooManySlides => format!("a deck has at most {MAX_SLIDES} slides"),
            Issue::SlideWithoutId => {
                "every slide needs its own id, starting with a letter".to_owned()
            }
            Issue::DuplicateSlideId => "two slides have the same id".to_owned(),
            Issue::MisplacedSlide => "every slide is a direct child of <body>".to_owned(),
            Issue::MisplacedNotes => {
                format!("<aside class=\"{NOTES_CLASS}\"> goes inside its slide")
            }
        }
    }
}

regex!(SLIDE_ID, r"\A[A-Za-z][A-Za-z0-9_-]{0,63}\z");
regex!(HEADING, r"\Ah[1-6]\z");

fn has_class(document: &Document, at: usize, name: &str) -> bool {
    attribute(document.attrs(at), "class").is_some_and(|c| c.split(js::space).any(|c| c == name))
}

fn is_slide(document: &Document, at: usize) -> bool {
    document.tag(at) == Some("section") && has_class(document, at, SLIDE_CLASS)
}

pub(crate) fn is_notes(document: &Document, at: usize) -> bool {
    document.tag(at) == Some("aside") && has_class(document, at, NOTES_CLASS)
}

/// The text under `at`, without what is under the nodes `skip` names.
fn text_of(document: &Document, at: usize, skip: &dyn Fn(usize) -> bool, out: &mut String) {
    if skip(at) {
        return;
    }
    if let Some(value) = document.text(at) {
        out.push_str(value);
    }
    for &child in &document.nodes[at].children {
        text_of(document, child, skip, out);
    }
}

fn spaced(document: &Document, at: usize, skip: &dyn Fn(usize) -> bool) -> String {
    let mut text = String::new();
    text_of(document, at, skip, &mut text);
    js::trim(&js::collapse(&text)).to_owned()
}

#[derive(Default)]
struct Found {
    slides: Vec<usize>,
    /// The notes of each slide, by the slide.
    notes: HashMap<usize, Vec<String>>,
    titles: HashMap<usize, String>,
    misplaced: Vec<Issue>,
}

impl Found {
    // Notes are read whole, once: read again at each level, nested ones would copy their text hundreds of times.
    fn visit(&mut self, document: &Document, at: usize, slide: Option<usize>, in_notes: bool) {
        let parent = document.tag(at).unwrap_or("");
        for &child in &document.nodes[at].children {
            let Some(tag) = document.tag(child) else {
                continue;
            };
            let mut inside = slide;
            if is_slide(document, child) {
                if parent == "body" {
                    self.slides.push(child);
                    inside = Some(child);
                } else {
                    self.misplaced.push(Issue::MisplacedSlide);
                }
            } else if is_notes(document, child) && !in_notes {
                match slide {
                    Some(slide) => {
                        let written = spaced(document, child, &|_| false);
                        self.notes.entry(slide).or_default().push(written);
                    }
                    None => self.misplaced.push(Issue::MisplacedNotes),
                }
            } else if let Some(slide) = slide.filter(|_| HEADING.is_match(tag)) {
                self.titles
                    .entry(slide)
                    .or_insert_with(|| spaced(document, child, &|_| false));
            }
            let in_notes = in_notes || is_notes(document, child);
            self.visit(document, child, inside, in_notes);
        }
    }
}

fn find(source: &str) -> Result<(Document, Found), TooComplex> {
    let document = parse_document(source)?;
    let mut found = Found::default();
    found.visit(&document, ROOT, None, false);
    Ok((document, found))
}

/// The slides in the order they are written.
///
/// # Errors
/// [`TooComplex`] when the screen is refused by the parser.
pub fn read_deck(source: &str) -> Result<Vec<Slide>, TooComplex> {
    let (document, mut found) = find(source)?;
    Ok(found
        .slides
        .iter()
        .filter_map(|&at| {
            let loc = document.nodes[at].loc.as_ref()?;
            let title = found
                .titles
                .remove(&at)
                .filter(|t| !t.is_empty())
                .unwrap_or_else(|| spaced(&document, at, &|node| is_notes(&document, node)));
            Some(Slide {
                id: attribute(document.attrs(at), "id").unwrap_or("").to_owned(),
                title: js::head(&title, 200).to_owned(),
                notes: found.notes.get(&at).map_or(String::new(), |n| n.join("\n")),
                start: loc.start,
                end: loc.end,
            })
        })
        .collect())
}

/// What is wrong with the deck, each thing once.
///
/// # Errors
/// [`TooComplex`] when the screen is refused by the parser.
pub fn check_deck(source: &str) -> Result<Vec<Issue>, TooComplex> {
    let (document, found) = find(source)?;
    let ids: Vec<&str> = found
        .slides
        .iter()
        .map(|&at| attribute(document.attrs(at), "id").unwrap_or(""))
        .collect();
    let mut codes = found.misplaced;
    if ids.is_empty() {
        codes.push(Issue::NoSlides);
    }
    if ids.len() > MAX_SLIDES {
        codes.push(Issue::TooManySlides);
    }
    if ids.iter().any(|id| !SLIDE_ID.is_match(id)) {
        codes.push(Issue::SlideWithoutId);
    }
    let named: Vec<&str> = ids.iter().copied().filter(|id| !id.is_empty()).collect();
    if named.iter().collect::<HashSet<_>>().len() != named.len() {
        codes.push(Issue::DuplicateSlideId);
    }
    // A screen can hold thousands of misplaced slides: each code is told once.
    let mut seen = HashSet::new();
    codes.retain(|code| seen.insert(*code));
    Ok(codes)
}

/// `source` with each stretch replaced, in one pass: a page rebuilt once per cut would block the server.
pub(crate) fn spliced(source: &str, edits: &mut [(usize, usize, String)]) -> String {
    edits.sort_by_key(|edit| edit.0);
    let mut out = String::with_capacity(source.len());
    let mut at = 0;
    for (start, end, text) in edits {
        out.push_str(&source[at..at.max(*start)]);
        out.push_str(text);
        at = at.max(*end);
    }
    out.push_str(&source[at..]);
    out
}

/// The page without its speaker's notes: what a preview of a deck serves. The rest stays byte for byte.
///
/// # Errors
/// [`TooComplex`] when the screen is refused by the parser.
pub fn without_notes(source: &str) -> Result<String, TooComplex> {
    let document = parse_document(source)?;
    let mut cuts = Vec::new();
    let mut pending = vec![ROOT];
    while let Some(at) = pending.pop() {
        match document.nodes[at].loc.as_ref() {
            // Whole: what is nested in notes goes with them.
            Some(loc) if is_notes(&document, at) => cuts.push((loc.start, loc.end, String::new())),
            _ => pending.extend(document.nodes[at].children.iter().rev()),
        }
    }
    Ok(spliced(source, &mut cuts))
}
