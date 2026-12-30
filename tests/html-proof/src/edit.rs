//! `element-ids.ts`, and the operations of `source-patches.ts` that cover every kind of position it uses:
//! start tag, text node, element extent and insertion point.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

use crate::dom::{Attr, Data, Dom, Loc, HTML, MAX_ATTRIBUTES_PER_TAG, MAX_ROOT_ATTRIBUTES, SVG};
use crate::parse::{parse_document, TooComplex};
use crate::replace::{graft, replacement};
use crate::sanitize::{js_space, js_trim};
use crate::serialize::{inner, outer};

pub const ID: &str = "data-cn-id";
const UNMARKED: [&str; 10] = [
    "script", "style", "template", "noscript", "meta", "link", "title", "base", "br", "wbr",
];
const SAMPLE: usize = 200;
/// The list of `source-patches.ts`, shorter than the serializer's.
const PATCH_VOID: [&str; 12] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track",
];

#[derive(Debug)]
pub struct Element {
    pub id: Option<String>,
    pub tag: String,
    pub node: usize,
    pub loc: Loc,
    dom_id: String,
    class_name: String,
    text: String,
    structure: String,
}

fn attribute<'a>(attrs: &'a [Attr], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|a| a.name == name)
        .map(|a| a.value.as_str())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// `String#slice(0, units)`, without ever halving a character.
fn head(value: &str, units: usize) -> &str {
    let mut used = 0;
    for (at, c) in value.char_indices() {
        used += c.len_utf16();
        if used > units {
            return &value[..at];
        }
    }
    value
}

fn collapse(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut blank = false;
    for c in value.chars() {
        if js_space(c) {
            if !blank {
                out.push(' ');
            }
            blank = true;
        } else {
            out.push(c);
            blank = false;
        }
    }
    out
}

struct Walk<'d> {
    dom: &'d Dom,
    found: HashMap<usize, Element>,
}

impl Walk<'_> {
    fn visit(&mut self, at: usize, structure: &str, inside: bool) -> String {
        let nodes = self.dom.nodes.borrow();
        let node = &nodes[at];
        let Data::Element { name, attrs, .. } = &node.data else {
            return String::new();
        };
        let tag = name.local.to_string();
        let mut entry = None;
        if let Some(loc) = &node.loc {
            let others = attrs.iter().filter(|a| a.name != ID).count();
            let room = if tag == "body" {
                let root = node.parent.map_or(0, |p| match &nodes[p].data {
                    Data::Element { attrs, .. } => attrs.len(),
                    _ => 0,
                });
                others + root < MAX_ROOT_ATTRIBUTES - 1
            } else {
                others < MAX_ATTRIBUTES_PER_TAG - 1
            };
            if inside
                && !UNMARKED.contains(&tag.as_str())
                && !self.found.contains_key(&loc.start)
                && room
            {
                entry = Some(loc.start);
                self.found.insert(
                    loc.start,
                    Element {
                        id: attribute(attrs, ID)
                            .filter(|i| valid_id(i))
                            .map(str::to_owned),
                        tag: tag.clone(),
                        node: at,
                        loc: loc.clone(),
                        dom_id: attribute(attrs, "id").unwrap_or("").to_owned(),
                        class_name: attribute(attrs, "class").unwrap_or("").to_owned(),
                        text: String::new(),
                        structure: structure.to_owned(),
                    },
                );
            }
        }
        let mut text = String::new();
        let mut counts: HashMap<String, usize> = HashMap::new();
        for &child in &node.children {
            match &nodes[child].data {
                Data::Text(value) => text.push_str(head(value, SAMPLE)),
                Data::Element { name, .. } => {
                    let child_tag = name.local.to_string();
                    let nth = counts.entry(child_tag.clone()).or_insert(0);
                    *nth += 1;
                    let mark = (inside || child_tag == "body") && tag != "svg";
                    let below = self.visit(child, &format!("{structure}>{child_tag}:{nth}"), mark);
                    text.push_str(&below);
                }
                _ => {}
            }
            let kept = head(&text, SAMPLE * 2).len();
            text.truncate(kept);
        }
        let collapsed = collapse(&text);
        let text = head(&collapsed, SAMPLE).to_owned();
        if let Some(entry) = entry.and_then(|key| self.found.get_mut(&key)) {
            let trimmed = js_trim(&text);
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

pub fn index_elements(source: &str) -> Result<(Dom, Vec<Element>), TooComplex> {
    let dom = parse_document(source)?;
    let roots = dom.nodes.borrow()[0].children.clone();
    let mut walk = Walk {
        dom: &dom,
        found: HashMap::new(),
    };
    for root in roots {
        let tag = match &dom.nodes.borrow()[root].data {
            Data::Element { name, .. } => name.local.to_string(),
            _ => continue,
        };
        walk.visit(root, &tag, false);
    }
    let mut elements: Vec<Element> = walk.found.into_values().collect();
    elements.sort_by_key(|e| e.loc.start);
    Ok((dom, elements))
}

type Sign = fn(&Element) -> String;
const SIGNS: [Sign; 5] = [
    |e| {
        if e.dom_id.is_empty() {
            String::new()
        } else {
            format!("{}\0{}", e.tag, e.dom_id)
        }
    },
    |e| {
        if e.text.is_empty() {
            String::new()
        } else {
            format!("{}\0{}\0{}", e.tag, e.class_name, e.text)
        }
    },
    |e| {
        if e.text.is_empty() {
            String::new()
        } else {
            format!("{}\0{}", e.tag, e.text)
        }
    },
    |e| {
        if e.class_name.is_empty() {
            String::new()
        } else {
            format!("{}\0{}", e.tag, e.class_name)
        }
    },
    |e| format!("{}\0{}", e.structure, e.class_name),
];

static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]{3,}").expect("a valid pattern"));

fn related(a: &Element, b: &Element) -> bool {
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
    elements: &[Element],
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

pub fn assign_ids(
    source: &str,
    previous: Option<&str>,
    mut create: impl FnMut() -> String,
) -> Result<(String, Vec<String>), TooComplex> {
    let (_, elements) = index_elements(source)?;
    let before = match previous {
        Some(previous) => index_elements(previous)?.1,
        None => Vec::new(),
    };
    let mut given: Vec<Option<String>> = vec![None; elements.len()];
    let mut used: HashSet<String> = HashSet::new();
    let had: HashMap<Option<&str>, &Element> =
        before.iter().map(|e| (e.id.as_deref(), e)).collect();
    let likeness = |e: &Element| {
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
            if used.insert(id.clone()) {
                given[at] = Some(id.clone());
            }
        }
    }

    let mut taken: HashSet<String> = given.iter().flatten().cloned().collect();
    for (level, sign) in SIGNS.iter().enumerate() {
        let (_, old) = unique(
            &before,
            |at| before[at].id.as_ref().is_some_and(|id| !taken.contains(id)),
            *sign,
        );
        let (order, new) = unique(&elements, |at| given[at].is_none(), *sign);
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
        given[at] = Some(id.clone());
        let (start, end, lead) = match element.loc.attrs.iter().find(|(name, _)| name == ID) {
            Some((_, (start, end))) => (*start, *end, ""),
            None => {
                let at =
                    element.loc.start + name_end(&source[element.loc.start..element.loc.start_end]);
                (at, at, " ")
            }
        };
        out.push_str(&source[copied..start]);
        out.push_str(lead);
        out.push_str(&format!("{ID}=\"{id}\""));
        copied = end;
    }
    out.push_str(&source[copied..]);
    let present: HashSet<&String> = given.iter().flatten().collect();
    let mut seen = HashSet::new();
    let lost = before
        .iter()
        .filter_map(|e| e.id.clone())
        .filter(|id| seen.insert(id.clone()) && !present.contains(id))
        .collect();
    Ok((out, lost))
}

/// Past `<name`.
fn name_end(written: &str) -> usize {
    written[1..]
        .find(|c| js_space(c) || c == '/' || c == '>')
        .map_or(written.len(), |at| at + 1)
}

// --- patches ---

/// `assertUrl`: a fragment or a relative path; an image may carry its own data.
pub fn url_inside(url: &str, image: bool) -> bool {
    let inside = !url.is_empty()
        && !url.chars().any(|c| c <= ' ' || c == '\\')
        && !url.starts_with('/')
        && !url.contains(':');
    inside || (image && IMAGE_DATA.is_match(url) && !url.chars().any(|c| c <= '\u{1f}'))
}

static IMAGE_DATA: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\A(?i-u:data:image/(png|jpeg|gif|webp|avif|svg\+xml)[;,])")
        .expect("a valid pattern")
});

fn is_void(tag: &str) -> bool {
    tag == "wbr" || PATCH_VOID.contains(&tag)
}

struct Edit {
    start: usize,
    end: usize,
    text: String,
}

type Refusal = &'static str;

fn escape_text(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
fn escape_attribute(value: &str) -> String {
    escape_text(value).replace('"', "&quot;")
}

static BAD_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"[;{}<>\\@\x00-\x1f]|/\*|(?i-u:(url|expression|image|image-set|src))[\s\u{feff}]*\(",
    )
    .expect("a valid pattern")
});
pub static OUTSIDE_PAINT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\\|/\*|(?i-u:image|image-set|src)[\s\u{feff}]*\(").expect("a valid pattern")
});
static URL_CALL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i-u:url)[\s\u{feff}]*\([\s\u{feff}]*(["']?)(#)?"#).expect("a valid pattern")
});
static ESCAPED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\\[0-9a-fA-F]").expect("a valid pattern"));
static FORBIDDEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\A(on|data-cn-|xmlns)|\A(href|src|srcset|srcdoc|style|action|formaction|nonce|http-equiv|is|ping|poster|background|data)\z").expect("a valid pattern")
});
static ATTRIBUTE_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\A[A-Za-z][A-Za-z0-9-]*\z").expect("a valid pattern"));
static PROPERTY_NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\A(--[A-Za-z0-9_-]+|-?[a-z][a-z-]*)\z").expect("a valid pattern")
});

/// `url(` to anything but a fragment: the look-ahead of the originals, done by hand.
pub fn outside_url(value: &str) -> bool {
    URL_CALL.captures_iter(value).any(|c| c.get(2).is_none())
}

pub fn style_value(value: &str) -> bool {
    let mut depth = 0i64;
    let mut quote = None;
    for c in value.chars() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
            }
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '(' => depth += 1,
            None if c == ')' => depth -= 1,
            None => {}
        }
        if depth < 0 {
            break;
        }
    }
    quote.is_none() && depth == 0 && !BAD_VALUE.is_match(value)
}

pub fn declarations(style: &str) -> Result<Vec<String>, Refusal> {
    let mut found = Vec::new();
    let mut current = String::new();
    let mut depth = 0i64;
    let mut quote = None;
    for c in style.chars() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
            }
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '(' => depth += 1,
            None if c == ')' => depth -= 1,
            None if c == ';' && depth <= 0 => {
                found.push(std::mem::take(&mut current));
                continue;
            }
            None => {}
        }
        current.push(c);
    }
    let open_comment = style
        .rfind("/*")
        .is_some_and(|at| !style[at + 2..].contains("*/"));
    if quote.is_some() || depth != 0 || open_comment {
        return Err("unsafe_source");
    }
    found.push(current);
    Ok(found
        .iter()
        .map(|d| js_trim(d).to_owned())
        .filter(|d| !d.is_empty())
        .collect())
}

fn restyle(style: &str, changes: &serde_json::Map<String, Value>) -> Result<String, Refusal> {
    let property = |declaration: &str| {
        let name = js_trim(declaration.split(':').next().unwrap_or("")).to_owned();
        if name.starts_with("--") {
            name
        } else {
            name.to_lowercase()
        }
    };
    let mut result = declarations(style)?;
    for (name, value) in changes {
        let value = value.as_str().unwrap_or("");
        if !PROPERTY_NAME.is_match(name) || !style_value(value) {
            return Err("invalid_value");
        }
        let at = result.iter().position(|d| &property(d) == name);
        result.retain(|d| &property(d) != name);
        if !js_trim(value).is_empty() {
            let at = at.unwrap_or(result.len()).min(result.len());
            result.insert(at, format!("{name}: {}", js_trim(value)));
        }
    }
    Ok(result.join("; "))
}

struct Patch<'a> {
    source: &'a str,
    dom: Dom,
}

impl Patch<'_> {
    fn attrs(&self, node: usize) -> Vec<Attr> {
        match &self.dom.nodes.borrow()[node].data {
            Data::Element { attrs, .. } => attrs.clone(),
            _ => Vec::new(),
        }
    }

    fn namespace(&self, node: usize) -> String {
        match &self.dom.nodes.borrow()[node].data {
            Data::Element { name, .. } => name.ns.to_string(),
            _ => String::new(),
        }
    }

    fn start_tag(&self, element: &Element, attrs: Vec<Attr>) -> Edit {
        let (start, end) = (element.loc.start, element.loc.start_end);
        let written = &self.source[start..end];
        let mut text = written[..name_end(written)].to_owned();
        for a in &attrs {
            let prefix = a
                .prefix
                .as_ref()
                .map(|p| format!("{p}:"))
                .unwrap_or_default();
            text.push_str(&format!(
                " {prefix}{}=\"{}\"",
                a.name,
                escape_attribute(&a.value)
            ));
        }
        text.push_str(if written.ends_with("/>") { " />" } else { ">" });
        if let Data::Element { attrs: kept, .. } =
            &mut self.dom.nodes.borrow_mut()[element.node].data
        {
            *kept = attrs;
        }
        Edit { start, end, text }
    }

    fn text_nodes(&self, node: usize, found: &mut Vec<usize>) {
        let nodes = self.dom.nodes.borrow();
        for &child in &nodes[node].children {
            match &nodes[child].data {
                Data::Text(value) if !js_trim(value).is_empty() => found.push(child),
                Data::Element { name, .. }
                    if !matches!(&*name.local, "script" | "style" | "template") =>
                {
                    self.text_nodes(child, found)
                }
                _ => {}
            }
        }
    }

    fn set_text(&self, target: &Element, value: &str) -> Result<Edit, Refusal> {
        if value.contains('\0') {
            return Err("invalid_value");
        }
        let tag = target.tag.as_str();
        if matches!(tag, "script" | "style" | "template")
            || is_void(tag)
            || self.namespace(target.node) != HTML
        {
            return Err("wrong_element");
        }
        let mut texts = Vec::new();
        self.text_nodes(target.node, &mut texts);
        let (has_elements, first_text) = {
            let nodes = self.dom.nodes.borrow();
            let children = &nodes[target.node].children;
            (
                children
                    .iter()
                    .any(|&c| matches!(nodes[c].data, Data::Element { .. })),
                children
                    .iter()
                    .copied()
                    .find(|&c| matches!(nodes[c].data, Data::Text(_))),
            )
        };
        if texts.len() > 1 || (texts.is_empty() && has_elements) {
            return Err("nested_markup");
        }
        let opening = |at: usize, content: &str| {
            let dropped = (tag == "pre" || tag == "textarea")
                && at == target.loc.start_end
                && content.starts_with(['\r', '\n']);
            if dropped {
                "\n"
            } else {
                ""
            }
        };
        let Some(node) = texts.first().copied().or(first_text) else {
            let node = self.dom.add(Data::Text(value.to_owned()), None);
            let mut nodes = self.dom.nodes.borrow_mut();
            nodes[node].parent = Some(target.node);
            nodes[target.node].children = vec![node];
            let at = target.loc.start_end;
            return Ok(Edit {
                start: at,
                end: at,
                text: format!("{}{}", opening(at, value), escape_text(value)),
            });
        };
        let mut nodes = self.dom.nodes.borrow_mut();
        let loc = nodes[node].loc.clone().ok_or("unsafe_source")?;
        let written = &self.source[loc.start..loc.end];
        let (before, after) = if texts.is_empty() {
            ("", "")
        } else {
            (
                &written[..written.len() - written.trim_start_matches(js_space).len()],
                &written[written.trim_end_matches(js_space).len()..],
            )
        };
        nodes[node].data = Data::Text(format!("{before}{value}{after}"));
        let text = format!(
            "{}{before}{}{after}",
            opening(loc.start, &format!("{before}{value}")),
            escape_text(value)
        );
        Ok(Edit {
            start: loc.start,
            end: loc.end,
            text,
        })
    }

    fn end_of(&self, node: usize) -> usize {
        let nodes = self.dom.nodes.borrow();
        let n = &nodes[node];
        let Data::Element { name, .. } = &n.data else {
            return n.loc.as_ref().map_or(0, |l| l.end);
        };
        if let Some((_, end)) = n.loc.as_ref().and_then(|l| l.end_tag) {
            return end;
        }
        let open = n.loc.as_ref().map_or(0, |l| l.start_end);
        if is_void(&name.local) {
            return open;
        }
        n.children
            .iter()
            .fold(open, |end, &child| end.max(self.end_of(child)))
    }

    fn extent(&self, element: &Element) -> (usize, usize, String) {
        let start = element.loc.start;
        let to = self.end_of(element.node).max(start);
        let end = start + self.source[start..to].trim_end_matches(js_space).len();
        let self_closed = self.namespace(element.node) != HTML
            && self.source[start..element.loc.start_end].ends_with("/>");
        let closed = self.dom.nodes.borrow()[element.node]
            .loc
            .as_ref()
            .is_some_and(|l| l.end_tag.is_some());
        let open = !closed && !is_void(&element.tag) && !self_closed;
        let written = &self.source[start..];
        let closing = if open {
            format!("</{}>", &written[1..name_end(written)])
        } else {
            String::new()
        };
        (start, end, closing)
    }

    fn indent_of(&self, at: usize) -> Option<&str> {
        let line = self.source[..at].rfind('\n').map_or(0, |i| i + 1);
        let before = &self.source[line..at];
        before
            .bytes()
            .all(|b| b == b' ' || b == b'\t')
            .then_some(before)
    }

    fn cut(&self, start: usize, end: usize) -> Edit {
        let rest = &self.source[end..];
        let after = rest.trim_start_matches([' ', '\t']);
        let newline = after
            .strip_prefix('\n')
            .or_else(|| after.strip_prefix("\r\n"))
            .map(|left| rest.len() - left.len());
        match (self.indent_of(start), newline) {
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

    fn detach(&self, node: usize) {
        let mut nodes = self.dom.nodes.borrow_mut();
        if let Some(parent) = nodes[node].parent {
            nodes[parent].children.retain(|&c| c != node);
        }
    }

    fn plan(
        &self,
        target: &Element,
        anchor: Option<&Element>,
        patch: &Value,
    ) -> Result<Vec<Edit>, Refusal> {
        let kind = patch["kind"].as_str().unwrap_or("");
        match kind {
            "set-text" => Ok(vec![
                self.set_text(target, patch["value"].as_str().unwrap_or(""))?
            ]),
            "set-style" => {
                let attrs = self.attrs(target.node);
                let changes = patch["styles"].as_object().ok_or("invalid_value")?;
                let style = restyle(attribute(&attrs, "style").unwrap_or(""), changes)?;
                Ok(vec![self.start_tag(
                    target,
                    with(attrs, "style", Some(style).filter(|s| !s.is_empty())),
                )])
            }
            "set-attributes" => {
                let mut attrs = self.attrs(target.node);
                for (name, value) in patch["attributes"].as_object().ok_or("invalid_value")? {
                    if !ATTRIBUTE_NAME.is_match(name) || FORBIDDEN.is_match(&name.to_lowercase()) {
                        return Err("invalid_attribute");
                    }
                    let value = value.as_str().map(str::to_owned);
                    if let Some(value) = &value {
                        let outside = if self.namespace(target.node) == SVG {
                            OUTSIDE_PAINT.is_match(value) || outside_url(value)
                        } else {
                            outside_url(value) || ESCAPED.is_match(value)
                        };
                        if value.contains('\0') || outside {
                            return Err("invalid_value");
                        }
                    }
                    attrs = with(attrs, name, value);
                }
                Ok(vec![self.start_tag(target, attrs)])
            }
            "remove" => {
                if target.tag == "body" {
                    return Err("root_element");
                }
                {
                    let nodes = self.dom.nodes.borrow();
                    let parent = nodes[target.node].parent.ok_or("unsafe_source")?;
                    let alone = nodes[parent]
                        .children
                        .iter()
                        .filter(|&&c| matches!(nodes[c].data, Data::Element { .. }))
                        .count()
                        == 1;
                    if alone
                        && matches!(&nodes[parent].data, Data::Element { name, .. } if &*name.local == "body")
                    {
                        return Err("last_element");
                    }
                }
                let (start, end, _) = self.extent(target);
                self.detach(target.node);
                Ok(vec![self.cut(start, end)])
            }
            "replace-element" => self.replace(target, patch["html"].as_str().unwrap_or("")),
            "move" => self.relocate(
                target,
                anchor.ok_or("element_not_found")?,
                patch["position"].as_str().unwrap_or(""),
            ),
            _ => Err("unsupported"),
        }
    }

    fn replace(&self, target: &Element, html: &str) -> Result<Vec<Edit>, Refusal> {
        if target.tag == "body" {
            return Err("root_element");
        }
        let (parent, ns, name) = {
            let nodes = self.dom.nodes.borrow();
            let parent = nodes[target.node].parent.ok_or("unsafe_source")?;
            let Data::Element { name, .. } = &nodes[parent].data else {
                return Err("unsafe_source");
            };
            (parent, name.ns.clone(), name.local.to_string())
        };
        let mut made = 0u64;
        // Numbers the harness reads as "a new id", whatever its value.
        let mut create = || {
            made += 1;
            format!("cn-f{made:011x}")
        };
        let (other, element) = replacement(
            html,
            ns,
            &name,
            (&self.dom, target.node),
            target.id.as_deref().unwrap_or(""),
            &mut create,
        )?;
        let (start, end, _) = self.extent(target);
        let element = graft(&self.dom, &other, element);
        {
            let mut nodes = self.dom.nodes.borrow_mut();
            nodes[element].parent = Some(parent);
            for child in &mut nodes[parent].children {
                if *child == target.node {
                    *child = element;
                }
            }
        }
        let mut text = String::new();
        outer(&self.dom, element, &mut text);
        Ok(vec![Edit { start, end, text }])
    }

    fn relocate(
        &self,
        target: &Element,
        anchor: &Element,
        position: &str,
    ) -> Result<Vec<Edit>, Refusal> {
        if target.tag == "body" {
            return Err("root_element");
        }
        let mut up = Some(anchor.node);
        while let Some(node) = up {
            if node == target.node {
                return Err("invalid_target");
            }
            up = self.dom.nodes.borrow()[node].parent;
        }
        let into = position == "inside";
        if if into {
            is_void(&anchor.tag)
        } else {
            anchor.tag == "body"
        } {
            return Err("invalid_target");
        }
        let (start, end, closing) = self.extent(target);
        let chunk = format!("{}{closing}", &self.source[start..end]);
        let (to_start, to_end, to_closing) = self.extent(anchor);
        let newline = if self.source.contains("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let line = self
            .indent_of(to_start)
            .map_or(String::new(), |indent| format!("{newline}{indent}"));
        self.detach(target.node);
        {
            let mut nodes = self.dom.nodes.borrow_mut();
            let parent = if into {
                anchor.node
            } else {
                nodes[anchor.node].parent.ok_or("unsafe_source")?
            };
            let at = if into {
                nodes[parent].children.len()
            } else {
                nodes[parent]
                    .children
                    .iter()
                    .position(|&c| c == anchor.node)
                    .unwrap_or(0)
                    + usize::from(position == "after")
            };
            nodes[parent].children.insert(at, target.node);
            nodes[target.node].parent = Some(parent);
        }
        let insert = match position {
            "before" => Edit {
                start: to_start,
                end: to_start,
                text: format!("{chunk}{line}"),
            },
            "after" => Edit {
                start: to_end,
                end: to_end,
                text: format!("{to_closing}{line}{chunk}"),
            },
            _ => {
                let end_tag = self.dom.nodes.borrow()[anchor.node]
                    .loc
                    .as_ref()
                    .and_then(|l| l.end_tag);
                let at = end_tag.map_or(to_end, |(start, _)| start);
                let tail = if end_tag.is_some() { "" } else { &to_closing };
                Edit {
                    start: at,
                    end: at,
                    text: format!("{chunk}{tail}"),
                }
            }
        };
        Ok(vec![self.cut(start, end), insert])
    }
}

fn with(mut attrs: Vec<Attr>, name: &str, value: Option<String>) -> Vec<Attr> {
    let at = attrs
        .iter()
        .position(|a| a.prefix.is_none() && a.name.to_lowercase() == name.to_lowercase());
    match (value, at) {
        (None, Some(at)) => {
            attrs.remove(at);
        }
        (Some(value), Some(at)) => attrs[at].value = value,
        (Some(value), None) => attrs.push(Attr {
            prefix: None,
            name: name.to_owned(),
            value,
        }),
        (None, None) => {}
    }
    attrs
}

/// What a tree says, leaving out how the space between things is written.
fn meaning(dom: &Dom) -> String {
    let collapsed = collapse(&inner(dom, 0));
    let mut out = String::with_capacity(collapsed.len());
    let mut after = false;
    for c in collapsed.chars() {
        if c == '<' || c == '>' {
            if out.ends_with(' ') && !after {
                out.pop();
            }
            out.push(c);
            after = true;
            continue;
        }
        if !(after && c == ' ') {
            out.push(c);
        }
        after = false;
    }
    out
}

pub fn apply_patch(source: &str, patch: &Value) -> Result<String, Refusal> {
    let too_complex = |TooComplex| "too_complex";
    let (dom, elements) = index_elements(source).map_err(too_complex)?;
    let find = |id: &str| {
        let mut found = elements.iter().filter(|e| e.id.as_deref() == Some(id));
        match (found.next(), found.next()) {
            (Some(element), None) => Ok(element),
            (Some(_), Some(_)) => Err("ambiguous_id"),
            _ => Err("element_not_found"),
        }
    };
    let target = find(patch["id"].as_str().unwrap_or(""))?;
    let anchor = match patch["kind"].as_str() {
        Some("move") => {
            if patch["targetId"] == patch["id"] {
                return Err("invalid_target");
            }
            Some(find(patch["targetId"].as_str().unwrap_or(""))?)
        }
        _ => None,
    };
    let context = Patch { source, dom };
    let mut edits = context.plan(target, anchor, patch)?;
    edits.sort_by(|a, b| b.start.cmp(&a.start).then(b.end.cmp(&a.end)));
    let mut result = source.to_owned();
    for edit in edits {
        let start = edit.start.min(result.len());
        let end = edit.end.clamp(start, result.len());
        if !result.is_char_boundary(start) || !result.is_char_boundary(end) {
            return Err("unsafe_source");
        }
        result.replace_range(start..end, &edit.text);
    }
    if meaning(&parse_document(&result).map_err(too_complex)?) != meaning(&context.dom) {
        return Err("unsafe_source");
    }
    Ok(result)
}
