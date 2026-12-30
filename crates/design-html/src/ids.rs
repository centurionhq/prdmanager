//! Stable element ids (`element-ids.ts`). Every element a person can point at carries a `data-cn-id`. The ids
//! are spliced into the source, which is otherwise left byte for byte as it was, and carried over when a screen
//! is written anew.

use std::collections::{HashMap, HashSet};

use crate::dom::{attribute, Data, Document, Loc, ROOT};
use crate::js::{self, regex};
use crate::parse::{parse_document, TooComplex};
use crate::sink::{MAX_ATTRIBUTES_PER_TAG, MAX_ROOT_ATTRIBUTES};

pub const ID_ATTRIBUTE: &str = "data-cn-id";
/// Nothing to point at: not shown, or a line break.
const UNMARKED: [&str; 10] = [
    "script", "style", "template", "noscript", "meta", "link", "title", "base", "br", "wbr",
];
const SAMPLE: usize = 200;

#[derive(Clone, Debug)]
pub struct SourceElement {
    pub id: Option<String>,
    pub tag: String,
    pub node: usize,
    pub loc: Loc,
    dom_id: String,
    class_name: String,
    text: String,
    structure: String,
}

impl SourceElement {
    /// What it shows, as the index reads it.
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The parser refuses a tag with too many attributes: the id is not what may tip one over.
fn has_room(document: &Document, at: usize) -> bool {
    let others = document
        .attrs(at)
        .iter()
        .filter(|a| a.name != ID_ATTRIBUTE)
        .count();
    if document.tag(at) != Some("body") {
        return others < MAX_ATTRIBUTES_PER_TAG - 1;
    }
    // `<html>` and `<body>` share one, smaller, allowance.
    let root = document.nodes[at]
        .parent
        .map_or(0, |p| document.attrs(p).len());
    others + root < MAX_ROOT_ATTRIBUTES - 1
}

struct Walk<'d> {
    document: &'d Document,
    found: HashMap<usize, SourceElement>,
}

impl Walk<'_> {
    fn visit(&mut self, at: usize, structure: &str, inside: bool) -> String {
        let document = self.document;
        let node = &document.nodes[at];
        let Some(element) = document.element(at) else {
            return String::new();
        };
        let (tag, attrs) = (element.tag, element.attrs);
        let mut entry = None;
        if let Some(loc) = &node.loc {
            // The parser may make several elements of one tag while it repairs markup: the first one counts.
            if inside
                && !UNMARKED.contains(&tag)
                && !self.found.contains_key(&loc.start)
                && has_room(document, at)
            {
                entry = Some(loc.start);
                let value = |name| attribute(attrs, name).unwrap_or("").to_owned();
                self.found.insert(
                    loc.start,
                    SourceElement {
                        id: attribute(attrs, ID_ATTRIBUTE)
                            .filter(|i| valid_id(i))
                            .map(str::to_owned),
                        tag: tag.to_owned(),
                        node: at,
                        loc: loc.clone(),
                        dom_id: value("id"),
                        class_name: value("class"),
                        text: String::new(),
                        structure: structure.to_owned(),
                    },
                );
            }
        }
        let mut text = String::new();
        let mut counts: HashMap<&str, usize> = HashMap::new();
        for &child in &node.children {
            match &document.nodes[child].data {
                Data::Text(value) => text.push_str(js::head(value, SAMPLE)),
                Data::Element { name, .. } => {
                    let child_tag: &str = &name.local;
                    let nth = counts.entry(child_tag).or_insert(0);
                    *nth += 1;
                    // A drawing is one thing to point at.
                    let mark = (inside || child_tag == "body") && tag != "svg";
                    let below = self.visit(child, &format!("{structure}>{child_tag}:{nth}"), mark);
                    text.push_str(&below);
                }
                _ => {}
            }
            let kept = js::head(&text, SAMPLE * 2).len();
            text.truncate(kept);
        }
        let text = js::head(&js::collapse(&text), SAMPLE).to_owned();
        if let Some(entry) = entry.and_then(|key| self.found.get_mut(&key)) {
            let trimmed = js::trim(&text);
            entry.text = if trimmed.is_empty() {
                ["alt", "src", "aria-label", "name"]
                    .iter()
                    .find_map(|n| attribute(attrs, n))
                    .unwrap_or("")
                    .to_owned()
            } else {
                trimmed.to_owned()
            };
        }
        text
    }
}

fn elements_of(document: &Document) -> Vec<SourceElement> {
    let mut walk = Walk {
        document,
        found: HashMap::new(),
    };
    for &root in &document.nodes[ROOT].children {
        if let Some(tag) = document.tag(root) {
            walk.visit(root, tag, false);
        }
    }
    let mut elements: Vec<SourceElement> = walk.found.into_values().collect();
    elements.sort_by_key(|e| e.loc.start);
    elements
}

/// The tree of a screen and the elements that carry, or should carry, an id, in the order they are written.
///
/// # Errors
/// [`TooComplex`] when the screen is refused by the parser.
pub fn index_elements(source: &str) -> Result<(Document, Vec<SourceElement>), TooComplex> {
    let document = parse_document(source)?;
    let elements = elements_of(&document);
    Ok((document, elements))
}

/// From the surest sign that two elements are the same one to the weakest. An empty key never matches.
type Sign = fn(&SourceElement) -> String;
const SIGNS: [Sign; 5] = [
    |e| key(&e.dom_id, &[&e.tag, &e.dom_id]),
    |e| key(&e.text, &[&e.tag, &e.class_name, &e.text]),
    |e| key(&e.text, &[&e.tag, &e.text]),
    |e| key(&e.class_name, &[&e.tag, &e.class_name]),
    |e| format!("{}\0{}", e.structure, e.class_name),
];

fn key(needed: &str, parts: &[&str]) -> String {
    if needed.is_empty() {
        String::new()
    } else {
        parts.join("\0")
    }
}

regex!(WORD, r"[\p{L}\p{N}]{3,}");

/// Being in the same place says little: it also takes a class, a word in common, or being the body.
fn related(a: &SourceElement, b: &SourceElement) -> bool {
    if a.tag == "body" || !a.class_name.is_empty() {
        return true;
    }
    let known_text = a.text.to_lowercase();
    let known: HashSet<&str> = WORD.find_iter(&known_text).map(|m| m.as_str()).collect();
    WORD.find_iter(&b.text.to_lowercase())
        .any(|m| known.contains(m.as_str()))
}

/// The keys only one element carries, in the order they first appear.
fn unique(
    elements: &[SourceElement],
    chosen: impl Fn(usize) -> bool,
    sign: Sign,
) -> (Vec<String>, HashMap<String, Option<usize>>) {
    let mut order = Vec::new();
    let mut by_key: HashMap<String, Option<usize>> = HashMap::new();
    for (at, element) in elements.iter().enumerate().filter(|(at, _)| chosen(*at)) {
        let key = sign(element);
        if key.is_empty() {
            continue;
        }
        by_key
            .entry(key.clone())
            .and_modify(|e| *e = None)
            .or_insert_with(|| {
                order.push(key);
                Some(at)
            });
    }
    (order, by_key)
}

/// The id each element has, or takes from the screen as it was.
fn carried(elements: &[SourceElement], before: &[SourceElement]) -> Vec<Option<String>> {
    let mut given: Vec<Option<String>> = vec![None; elements.len()];
    let mut used: HashSet<&str> = HashSet::new();
    // Of the elements that repeat an id, the one most like the element that had it keeps it; else the first.
    let had: HashMap<Option<&str>, &SourceElement> =
        before.iter().map(|e| (e.id.as_deref(), e)).collect();
    let likeness = |e: &SourceElement| {
        had.get(&e.id.as_deref())
            .and_then(|original| {
                SIGNS
                    .iter()
                    .position(|sign| !sign(e).is_empty() && sign(e) == sign(original))
            })
            .unwrap_or(SIGNS.len())
    };
    let mut order: Vec<usize> = (0..elements.len()).collect();
    order.sort_by_cached_key(|&at| likeness(&elements[at]));
    for at in order {
        if let Some(id) = &elements[at].id {
            if used.insert(id) {
                given[at] = Some(id.clone());
            }
        }
    }
    let mut taken: HashSet<String> = given.iter().flatten().cloned().collect();
    for (level, sign) in SIGNS.iter().enumerate() {
        let (_, old) = unique(
            before,
            |at| before[at].id.as_ref().is_some_and(|id| !taken.contains(id)),
            *sign,
        );
        let (order, new) = unique(elements, |at| given[at].is_none(), *sign);
        for key in order {
            let Some(Some(at)) = new.get(&key).copied() else {
                continue;
            };
            let Some(Some(was)) = old.get(&key).copied() else {
                continue;
            };
            let Some(id) = &before[was].id else { continue };
            if taken.contains(id)
                || (level == SIGNS.len() - 1 && !related(&before[was], &elements[at]))
            {
                continue;
            }
            given[at] = Some(id.clone());
            taken.insert(id.clone());
        }
    }
    given
}

/// Past `<name`.
pub(crate) fn name_end(written: &str) -> usize {
    written
        .char_indices()
        .skip(1)
        .find(|&(_, c)| js::space(c) || c == '/' || c == '>')
        .map_or(written.len(), |(at, _)| at)
}

/// A new element id.
///
/// # Panics
/// If the system gives no random bytes.
#[must_use]
pub fn random_id() -> String {
    let mut bytes = [0u8; 6];
    getrandom::fill(&mut bytes).expect("the system gives random bytes");
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("cn-{hex}")
}

#[derive(Debug)]
pub struct Assigned {
    pub html: String,
    /// Ids of `previous` that no element has now: what pointed at them has to say so.
    pub lost: Vec<String>,
}

/// `source` with every element that needs an id carrying one; `previous` is the same screen as it was.
///
/// # Errors
/// [`TooComplex`] when either screen is refused by the parser.
pub fn assign_ids(source: &str, previous: Option<&str>) -> Result<Assigned, TooComplex> {
    assign_ids_with(source, previous, &mut random_id)
}

/// [`assign_ids`] with the ids `create` makes.
///
/// # Errors
/// [`TooComplex`] when either screen is refused by the parser.
pub fn assign_ids_with(
    source: &str,
    previous: Option<&str>,
    create: &mut dyn FnMut() -> String,
) -> Result<Assigned, TooComplex> {
    let (_, elements) = index_elements(source)?;
    let before = match previous {
        Some(previous) => index_elements(previous)?.1,
        None => Vec::new(),
    };
    let mut given = carried(&elements, &before);
    let mut known: HashSet<String> = before
        .iter()
        .filter_map(|e| e.id.clone())
        .chain(given.iter().flatten().cloned())
        .collect();

    let mut out = String::with_capacity(source.len());
    let mut copied = 0;
    for (at, element) in elements.iter().enumerate() {
        if given[at].is_some() && given[at] == element.id {
            continue;
        }
        let id = given[at].clone().unwrap_or_else(|| loop {
            let id = create();
            if known.insert(id.clone()) {
                break id;
            }
        });
        // Over the unusable one that is there, or after the tag's name.
        let (start, end, lead) = if let Some((start, end)) = element.loc.attr(ID_ATTRIBUTE) {
            (start, end, "")
        } else {
            let tag = &source[element.loc.start..element.loc.start_end];
            let at = element.loc.start + name_end(tag);
            (at, at, " ")
        };
        out.push_str(&source[copied..start]);
        out.push_str(lead);
        out.push_str(&format!("{ID_ATTRIBUTE}=\"{id}\""));
        copied = end;
        given[at] = Some(id);
    }
    out.push_str(&source[copied..]);
    let present: HashSet<&String> = given.iter().flatten().collect();
    let mut seen = HashSet::new();
    let lost = before
        .iter()
        .filter_map(|e| e.id.clone())
        .filter(|id| seen.insert(id.clone()) && !present.contains(id))
        .collect();
    Ok(Assigned { html: out, lost })
}
