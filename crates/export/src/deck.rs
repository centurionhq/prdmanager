//! Port of the reading half of `design/deck.ts`: the slides of a deck and their speaker notes.

use crate::dom::{self, Data, Node};
use crate::page::has_class;
use crate::Error;

const MAX_SLIDES: usize = 100;

fn text_of(nodes: &[Node], node: usize) -> String {
    match &nodes[node].data {
        Data::Text(text) => text.clone(),
        _ => nodes[node]
            .children
            .iter()
            .map(|&child| text_of(nodes, child))
            .collect(),
    }
}

fn tag(node: &Node) -> Option<&str> {
    match &node.data {
        Data::Element { name, .. } => Some(&name.local),
        _ => None,
    }
}

struct Walk<'a> {
    nodes: &'a [Node],
    /// The notes of each slide, in the order the slides are written.
    slides: Vec<Vec<String>>,
}

impl Walk<'_> {
    fn visit(&mut self, node: usize, slide: Option<usize>, quoted: bool) {
        let nodes = self.nodes;
        let parent_is_body = tag(&nodes[node]) == Some("body");
        for &child in &nodes[node].children {
            if tag(&nodes[child]).is_none() {
                continue;
            }
            let mut inside = slide;
            let is_notes = has_class(&nodes[child], "aside", "notes");
            if has_class(&nodes[child], "section", "slide") {
                if parent_is_body {
                    inside = Some(self.slides.len());
                    self.slides.push(Vec::new());
                }
            } else if let (true, false, Some(of)) = (is_notes, quoted, slide) {
                let said = text_of(nodes, child);
                self.slides[of].push(said.split_whitespace().collect::<Vec<_>>().join(" "));
            }
            self.visit(child, inside, quoted || is_notes);
        }
    }
}

/// The speaker notes of every slide of the page, one entry per slide.
///
/// # Errors
/// [`Error::NoSlides`], [`Error::TooManySlides`] or [`Error::DesignTooComplex`].
pub fn slide_notes(page: &str) -> Result<Vec<String>, Error> {
    let parsed = dom::parse(page)?;
    let nodes = parsed.nodes();
    let mut walk = Walk {
        nodes: &nodes,
        slides: Vec::new(),
    };
    walk.visit(0, None, false);
    match walk.slides.len() {
        0 => Err(Error::NoSlides),
        n if n > MAX_SLIDES => Err(Error::TooManySlides),
        _ => Ok(walk.slides.iter().map(|notes| notes.join("\n")).collect()),
    }
}
