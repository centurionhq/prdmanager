//! Where a comment's anchor stands against the screen as it is now (`comment-anchors.ts`, SDD-142). A comment
//! keeps what its element looked like when it was made; the state is worked out from that and the current
//! source. The snapshots are stored, so they are byte for byte those of Node.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::deck::read_deck;
use crate::dom::{Document, ROOT};
use crate::ids::{index_elements, ID_ATTRIBUTE};
use crate::js::{self, regex};
use crate::serialize::inner;

regex!(IDS, r#" data-cn-id="[^"]*""#);
regex!(AROUND_BRACKET, " ?([<>]) ?");

/// What a comment points at, as far as its state goes.
#[derive(Clone, Copy, Debug, Default)]
pub struct Anchor<'a> {
    pub element_id: Option<&'a str>,
    pub slide_id: Option<&'a str>,
}

/// What was anchored to looked like.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Snapshot {
    /// The element commented on: what it says and where it is.
    Element {
        tag: String,
        content: String,
        position: String,
    },
    /// A point or area of a slide: what the slide says and its place in the deck.
    Slide { slide: String, number: usize },
    /// A point or area of no element: the whole screen.
    File { file: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Current,
    Moved,
    Outdated,
    Lost,
}

fn digest(value: &str) -> String {
    let hash = Sha256::digest(value.as_bytes());
    hash.iter().take(16).map(|b| format!("{b:02x}")).collect()
}

/// What an element says, however its source is spaced and whatever ids are inside it.
fn content_of(document: &Document, at: usize) -> String {
    let mut attrs: Vec<String> = document
        .attrs(at)
        .iter()
        .filter(|a| a.name != ID_ATTRIBUTE)
        .map(|a| format!("{}={}", a.name, a.value))
        .collect();
    // `Array#sort` compares UTF-16 units.
    attrs.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let written = inner(document, at);
    let written = IDS.replace_all(&written, "");
    let written = js::collapse(&written);
    let written = AROUND_BRACKET.replace_all(&written, "$1");
    digest(&serde_json::json!([attrs, js::trim(&written)]).to_string())
}

/// Its place among the elements around it, from the root.
fn position_of(document: &Document, at: usize) -> String {
    let mut steps = Vec::new();
    let mut node = at;
    while let Some(parent) = document.nodes[node].parent {
        let place = document.nodes[parent]
            .children
            .iter()
            .filter(|&&c| document.element(c).is_some())
            .position(|&c| c == node);
        steps.push(place.map_or_else(|| "-1".to_owned(), |p| p.to_string()));
        if parent == ROOT {
            break;
        }
        node = parent;
    }
    steps.reverse();
    steps.join(".")
}

struct Elements {
    document: Document,
    /// The first element of each id, with its node and tag.
    by_id: HashMap<String, (usize, String)>,
}

/// Everything about one screen, read once however many comments it has.
pub struct Reader {
    /// `None` for a screen that is gone.
    source: Option<String>,
    elements: OnceCell<Option<Elements>>,
    slides: OnceCell<HashMap<String, (String, usize)>>,
    /// Each element is taken once: many comments can sit on one large element.
    taken: RefCell<HashMap<String, Option<Snapshot>>>,
    file: OnceCell<String>,
}

impl Reader {
    #[must_use]
    pub fn new(source: Option<String>) -> Self {
        Self {
            source,
            elements: OnceCell::new(),
            slides: OnceCell::new(),
            taken: RefCell::default(),
            file: OnceCell::new(),
        }
    }

    fn element(&self, source: &str, id: &str) -> Option<Snapshot> {
        if let Some(taken) = self.taken.borrow().get(id) {
            return taken.clone();
        }
        let taken = self.take(source, id);
        self.taken.borrow_mut().insert(id.to_owned(), taken.clone());
        taken
    }

    fn take(&self, source: &str, id: &str) -> Option<Snapshot> {
        let elements = self.elements.get_or_init(|| {
            let (document, found) = index_elements(source).ok()?;
            let mut by_id = HashMap::new();
            for element in found {
                if let Some(id) = element.id {
                    by_id.entry(id).or_insert((element.node, element.tag));
                }
            }
            Some(Elements { document, by_id })
        });
        let elements = elements.as_ref()?;
        let (at, tag) = elements.by_id.get(id)?;
        Some(Snapshot::Element {
            tag: tag.clone(),
            content: content_of(&elements.document, *at),
            position: position_of(&elements.document, *at),
        })
    }

    fn slide(&self, source: &str, id: &str) -> Option<Snapshot> {
        let slides = self.slides.get_or_init(|| {
            let slides = read_deck(source).unwrap_or_default();
            slides
                .into_iter()
                .enumerate()
                .map(|(at, slide)| {
                    let written = IDS.replace_all(&source[slide.start..slide.end], "");
                    (slide.id, (digest(&js::collapse(&written)), at + 1))
                })
                .collect()
        });
        let (slide, number) = slides.get(id)?.clone();
        Some(Snapshot::Slide { slide, number })
    }

    /// `None` when the anchor names something the screen does not have.
    #[must_use]
    pub fn snapshot(&self, anchor: Anchor<'_>) -> Option<Snapshot> {
        let source = self.source.as_deref()?;
        match (anchor.element_id, anchor.slide_id) {
            (Some(id), _) => self.element(source, id),
            (None, Some(slide)) => self.slide(source, slide),
            (None, None) => Some(Snapshot::File {
                file: self.file.get_or_init(|| digest(source)).clone(),
            }),
        }
    }

    #[must_use]
    pub fn state(&self, anchor: Anchor<'_>, before: &Snapshot) -> State {
        let Some(now) = self.snapshot(anchor) else {
            return State::Lost;
        };
        let moved = |same| if same { State::Current } else { State::Moved };
        match (now, before) {
            (Snapshot::File { file }, Snapshot::File { file: was }) if file == *was => {
                State::Current
            }
            (
                Snapshot::Slide { slide, number },
                Snapshot::Slide {
                    slide: was,
                    number: then,
                },
            ) if slide == *was => moved(number == *then),
            (
                Snapshot::Element {
                    tag,
                    content,
                    position,
                },
                Snapshot::Element {
                    tag: old_tag,
                    content: was,
                    position: then,
                },
            ) if tag == *old_tag && content == *was => moved(position == *then),
            _ => State::Outdated,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANCHOR: Anchor<'_> = Anchor {
        element_id: Some("p"),
        slide_id: None,
    };

    fn state(before: &str, after: Option<&str>) -> State {
        let snapshot = Reader::new(Some(before.into())).snapshot(ANCHOR).unwrap();
        Reader::new(after.map(str::to_owned)).state(ANCHOR, &snapshot)
    }

    #[test]
    fn an_anchor_is_followed_through_the_changes_of_its_screen() {
        let screen = r#"<p data-cn-id="p">uno</p>"#;
        assert_eq!(state(screen, Some(screen)), State::Current);
        let moved = format!("<h1>x</h1>{screen}");
        assert_eq!(state(screen, Some(&moved)), State::Moved);
        let changed = r#"<p data-cn-id="p">dos</p>"#;
        assert_eq!(state(screen, Some(changed)), State::Outdated);
        assert_eq!(state(screen, Some("<p>uno</p>")), State::Lost);
        assert_eq!(state(screen, None), State::Lost);
    }
}
