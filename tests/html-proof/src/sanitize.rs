//! `sanitize.ts`, over the same allowlists. The CSS scanner is carried over as it is: a CSS library would
//! rewrite the whole sheet and is not a filter.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use base64::Engine as _;
use regex::Regex;

use crate::dom::{Attr, Data, Dom, Node, HTML, SVG};
use crate::parse::{parse_document, TooComplex};
use crate::serialize::{open_tag, text, VOID};

pub const HTML_ELEMENTS: &str = "html head body title style main header footer nav section article aside h1 h2 h3 h4 h5 h6 hgroup address p div span a br hr wbr pre code kbd samp var blockquote q cite em strong b i u s small mark sub sup del ins abbr dfn time data ruby rt rp bdi bdo ul ol li dl dt dd menu figure figcaption img picture table caption colgroup col thead tbody tfoot tr th td form fieldset legend label input textarea select option optgroup datalist button output progress meter details summary dialog search";
const ANIMATION_ELEMENTS: &str = "animate animateMotion animateTransform set mpath";
const ANIMATABLE: &str = "color cx cy d dx dy fill fill-opacity flood-color flood-opacity fx fy height offset opacity points r rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity stroke-width transform viewBox width x x1 x2 y y1 y2";
const ANIMATION_ATTRIBUTES: &str = "accumulate additive attributeName attributeType begin by calcMode dur end fill from id keyPoints keySplines keyTimes max min path repeatCount repeatDur restart rotate to type values";
pub const SVG_ELEMENTS: &str = "animate animateMotion animateTransform set mpath svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop pattern clipPath mask marker title desc filter feGaussianBlur feOffset feMerge feMergeNode feFlood feComposite feColorMatrix feDropShadow feBlend";
const HTML_ATTRIBUTES: &str = "accept alt autocomplete checked cite class cols colspan datetime dir disabled for headers height hidden high id inputmode label lang list low max maxlength min minlength multiple name open optimum pattern placeholder readonly required reversed role rows rowspan scope selected size span spellcheck start step style tabindex title translate type value width wrap";
const SVG_ATTRIBUTES: &str = "aria-hidden aria-label class clip-path clip-rule clipPathUnits color cx cy d dominant-baseline dx dy fill fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-weight focusable fx fy gradientTransform gradientUnits height id in in2 letter-spacing marker-end marker-mid marker-start markerHeight markerUnits markerWidth mask maskUnits mode offset opacity operator orient patternTransform patternUnits points preserveAspectRatio r refX refY result role rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width style text-anchor transform type values vector-effect viewBox width x x1 x2 xmlns y y1 y2";

const MAX_TOTAL_BYTES: usize = 5 * 1024 * 1024;
const MAX_ATTACHED_BYTES: usize = 16 * 1024 * 1024;
pub const TOO_COMPLEX: &str = "<!DOCTYPE html><html><head></head><body><p>Este diseño es demasiado complejo para mostrarlo.</p></body></html>";

pub fn has(list: &str, word: &str) -> bool {
    !word.is_empty() && list.split(' ').any(|w| w == word)
}

/// JavaScript's `\s` and `trim`, which are not Rust's.
pub fn js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

pub fn js_trim(value: &str) -> &str {
    value.trim_matches(js_space)
}

macro_rules! regex {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> =
            LazyLock::new(|| Regex::new($pattern).expect("a valid pattern"));
    };
}

regex!(ESCAPE, r"\\(?:([0-9a-fA-F]{1,6})[ \t\n]?|([^\n]))");
regex!(IMPORT, r"(?i-u:@import\b)[^;]*;?");
regex!(IMAGE_SET, r"(?i-u:image-set\()");
regex!(OPENING, r"(?i-u:url\()");
regex!(
    URL_FUNCTION,
    r#"\A(?i-u:url\()[ \t\n\r\x0C]{0,16}(?:"([^"\\\n\r\x0C]*)"|'([^'\\\n\r\x0C]*)'|([^"'()\\ \t\n\r\x0C]*))[ \t\n\r\x0C]{0,16}\)"#
);
regex!(
    SAFE_DATA_URL,
    r"\A(?i-u:data:(image/(png|jpeg|gif|webp|svg\+xml|avif)|font/(woff2?|ttf|otf))[;,])"
);
regex!(FRAGMENT, r"\A#[A-Za-z0-9_\-.:]*\z");
regex!(
    IMAGE_PATH,
    r"\Aassets/[A-Za-z0-9_][A-Za-z0-9._-]{0,120}\.(png|jpg|gif|webp|svg)\z"
);
regex!(DATA_NAME, r"\A(data|aria)-[a-z0-9_.-]+\z");
regex!(SCRIPT_URL, r"(?i-u:(javascript|vbscript|data):)");
regex!(SEGMENT, r"\A[A-Za-z0-9_][A-Za-z0-9._-]*\z");

fn unescape_names(css: &str) -> String {
    ESCAPE
        .replace_all(css, |found: &regex::Captures<'_>| {
            let character = match found.get(1) {
                Some(hex) => char::from_u32(
                    u32::from_str_radix(hex.as_str(), 16)
                        .unwrap_or(0)
                        .min(0x10_ffff),
                ),
                None => found.get(2).and_then(|l| l.as_str().chars().next()),
            };
            match character {
                Some(c) if c.is_ascii_alphabetic() || c == '-' => c.to_string(),
                _ => found[0].to_owned(),
            }
        })
        .into_owned()
}

pub fn sanitize_css(css: &str) -> String {
    let unescaped = unescape_names(css);
    let named = IMPORT.replace_all(&unescaped, " ");
    let named = IMAGE_SET.replace_all(&named, "removed(");
    let mut result = String::new();
    let mut copied = 0;
    let mut from = 0;
    while let Some(found) = OPENING.find_at(&named, from) {
        let whole = URL_FUNCTION.captures(&named[found.start()..]);
        let target = whole
            .as_ref()
            .and_then(|w| w.get(1).or(w.get(2)).or(w.get(3)))
            .map_or("", |m| js_trim(m.as_str()));
        let end = whole
            .as_ref()
            .map(|w| found.start() + w.get(0).map_or(0, |m| m.end()));
        match end {
            Some(end) if SAFE_DATA_URL.is_match(target) || FRAGMENT.is_match(target) => from = end,
            _ => {
                result.push_str(&named[copied..found.start()]);
                result.push_str(if end.is_some() {
                    "url(\"\")"
                } else {
                    "removed("
                });
                copied = end.unwrap_or(found.end());
                from = copied;
            }
        }
    }
    result.push_str(&named[copied..]);
    result.replace("</", "<\\/")
}

fn is_design_path(path: &str) -> bool {
    let segments: Vec<&str> = path.split('/').collect();
    path.len() <= 200
        && segments.len() <= 6
        && segments.iter().all(|s| SEGMENT.is_match(s))
        && ["html", "css", "svg", "md", "json", "txt"].iter().any(|e| {
            segments
                .last()
                .is_some_and(|n| n.ends_with(&format!(".{e}")))
        })
}

fn resolve_reference(from: &str, reference: &str) -> Option<String> {
    let bare = js_trim(reference).split(['?', '#']).next().unwrap_or("");
    if bare.is_empty() || bare.starts_with('/') || bare.contains(':') || bare.contains('\\') {
        return None;
    }
    let mut segments: Vec<&str> = from.split('/').collect();
    segments.pop();
    for segment in bare.split('/') {
        match segment {
            "." => {}
            ".." => {
                segments.pop()?;
            }
            _ => segments.push(segment),
        }
    }
    Some(segments.join("/")).filter(|p| is_design_path(p))
}

fn resolve_image(from: &str, reference: &str) -> Option<String> {
    let bare = js_trim(reference);
    let path = if from.contains('/') {
        bare
    } else {
        bare.strip_prefix("./").unwrap_or(bare)
    };
    IMAGE_PATH.is_match(path).then(|| path.to_owned())
}

pub struct Context<'a> {
    pub path: &'a str,
    pub resources: &'a HashMap<String, String>,
    pub images: &'a HashMap<String, String>,
    bytes: usize,
    attached: usize,
    stylesheets: HashSet<String>,
    svgs: HashMap<String, String>,
}

impl<'a> Context<'a> {
    pub fn new(
        path: &'a str,
        resources: &'a HashMap<String, String>,
        images: &'a HashMap<String, String>,
    ) -> Self {
        Context {
            path,
            resources,
            images,
            bytes: 0,
            attached: 0,
            stylesheets: HashSet::new(),
            svgs: HashMap::new(),
        }
    }

    fn embed(&mut self, content: &str) -> Result<(), TooComplex> {
        self.bytes += content.len();
        (self.bytes <= MAX_TOTAL_BYTES)
            .then_some(())
            .ok_or(TooComplex)
    }

    fn image_source(&mut self, value: &str) -> Result<Option<String>, TooComplex> {
        if SAFE_DATA_URL.is_match(js_trim(value)) {
            return Ok(Some(js_trim(value).to_owned()));
        }
        if let Some(image) = resolve_image(self.path, value).and_then(|p| self.images.get(&p)) {
            self.attached += image.len();
            return if self.attached > MAX_ATTACHED_BYTES {
                Err(TooComplex)
            } else {
                Ok(Some(image.clone()))
            };
        }
        let Some(target) = resolve_reference(self.path, value).filter(|t| t.ends_with(".svg"))
        else {
            return Ok(None);
        };
        let Some(content) = self.resources.get(&target) else {
            return Ok(None);
        };
        let source = self
            .svgs
            .entry(target)
            .or_insert_with(|| {
                format!(
                    "data:image/svg+xml;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(content)
                )
            })
            .clone();
        self.embed(&source)?;
        Ok(Some(source))
    }

    fn links(&self, value: &str) -> Vec<Attr> {
        let href = |value: &str| plain("href", value);
        if FRAGMENT.is_match(js_trim(value)) {
            return vec![href(js_trim(value))];
        }
        match resolve_reference(self.path, value) {
            Some(target) if target.ends_with(".html") && self.resources.contains_key(&target) => {
                vec![href("#"), plain("data-cn-href", &target)]
            }
            _ => vec![href("#")],
        }
    }
}

fn plain(name: &str, value: &str) -> Attr {
    Attr {
        prefix: None,
        name: name.to_owned(),
        value: value.to_owned(),
    }
}

fn get<'a>(attrs: &'a [Attr], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|a| a.name == name)
        .map(|a| a.value.as_str())
}

fn html_attributes(
    tag: &str,
    attrs: &[Attr],
    context: &mut Context<'_>,
) -> Result<Vec<Attr>, TooComplex> {
    let mut kept = Vec::new();
    for attribute in attrs {
        let (name, value) = (attribute.name.as_str(), attribute.value.as_str());
        if attribute.prefix.is_some() {
            continue;
        }
        match name {
            "href" if tag == "a" => kept.extend(context.links(value)),
            "href" => {}
            "src" => {
                let source = if tag == "img" {
                    context.image_source(value)?
                } else {
                    None
                };
                kept.extend(source.map(|s| plain(name, &s)));
            }
            "style" => kept.push(plain(name, &sanitize_css(value))),
            "data-cn-href" => {}
            _ if has(HTML_ATTRIBUTES, name) || DATA_NAME.is_match(name) => {
                kept.push(attribute.clone())
            }
            _ => {}
        }
    }
    Ok(kept)
}

fn svg_attributes(tag: &str, attrs: &[Attr]) -> Vec<Attr> {
    let allowed = if has(ANIMATION_ELEMENTS, tag) {
        ANIMATION_ATTRIBUTES
    } else {
        SVG_ATTRIBUTES
    };
    attrs
        .iter()
        .filter_map(|attribute| {
            let name = attribute.name.as_str();
            if name == "href" {
                return FRAGMENT
                    .is_match(js_trim(&attribute.value))
                    .then(|| attribute.clone());
            }
            match attribute.prefix.as_deref() {
                Some("xmlns") => return Some(attribute.clone()),
                Some(_) => return None,
                None => {}
            }
            let data = name
                .strip_prefix("data-")
                .is_some_and(|rest| !rest.starts_with("cn-href"))
                && DATA_NAME.is_match(name);
            (has(allowed, name) || data).then(|| plain(name, &sanitize_css(&attribute.value)))
        })
        .collect()
}

fn unsafe_animation(tag: &str, attrs: &[Attr]) -> bool {
    if !has(ANIMATION_ELEMENTS, tag) || tag == "mpath" {
        return false;
    }
    match get(attrs, "attributeName") {
        Some(target) => {
            if if tag == "animateTransform" {
                target != "transform"
            } else {
                !has(ANIMATABLE, target)
            } {
                return true;
            }
        }
        None if tag != "animateMotion" => return true,
        None => {}
    }
    attrs.iter().any(|a| {
        matches!(a.name.as_str(), "from" | "to" | "by" | "values")
            && SCRIPT_URL.is_match(&a.value.chars().filter(|&c| c > ' ').collect::<String>())
    })
}

fn harmless_meta(attrs: &[Attr]) -> bool {
    let viewport = attrs
        .iter()
        .any(|a| a.name == "name" && a.value.to_lowercase() == "viewport");
    attrs.iter().all(|a| {
        if viewport {
            a.name == "name" || a.name == "content"
        } else {
            a.name == "charset"
        }
    })
}

struct Cleaner<'n, 'c> {
    nodes: &'n [Node],
    context: Context<'c>,
    out: String,
    /// Inside an uploaded SVG, which is read as XML: only SVG elements, and every style sanitized.
    only_svg: bool,
}

impl Cleaner<'_, '_> {
    fn element(
        &mut self,
        tag: &str,
        attrs: &[Attr],
        children: &[usize],
        parent: usize,
    ) -> Result<(), TooComplex> {
        open_tag(tag, attrs, &mut self.out);
        for &child in children {
            self.node(child, parent)?;
        }
        self.out.push_str("</");
        self.out.push_str(tag);
        self.out.push('>');
        Ok(())
    }

    fn style(&mut self, css: &str, attrs: &[Attr]) {
        open_tag("style", attrs, &mut self.out);
        self.out.push_str(&sanitize_css(css));
        self.out.push_str("</style>");
    }

    fn node(&mut self, at: usize, parent: usize) -> Result<(), TooComplex> {
        let node = &self.nodes[at];
        let (name, attrs) = match &node.data {
            Data::Text(value) => {
                let in_svg_style = self.only_svg
                    && matches!(&self.nodes[parent].data, Data::Element { name, .. } if &*name.local == "style");
                if in_svg_style {
                    text(&sanitize_css(value), &self.nodes[parent], &mut self.out);
                } else {
                    text(value, &self.nodes[parent], &mut self.out);
                }
                return Ok(());
            }
            Data::Doctype(_) => {
                self.out.push_str("<!DOCTYPE html>");
                return Ok(());
            }
            Data::Element { name, attrs, .. } => (name, attrs),
            _ => return Ok(()),
        };
        let tag: &str = &name.local;
        if &*name.ns == SVG {
            if !has(SVG_ELEMENTS, tag) || unsafe_animation(tag, attrs) {
                return Ok(());
            }
            let attrs = svg_attributes(tag, attrs);
            return self.element(tag, &attrs, &node.children, at);
        }
        if &*name.ns != HTML || self.only_svg {
            return Ok(());
        }
        match tag {
            "link" => return self.stylesheet(attrs),
            "meta" => {
                if harmless_meta(attrs) {
                    open_tag(tag, attrs, &mut self.out);
                }
                return Ok(());
            }
            _ => {}
        }
        if !has(HTML_ELEMENTS, tag) {
            return Ok(());
        }
        let attrs = html_attributes(tag, attrs, &mut self.context)?;
        if tag == "style" {
            let css: String = node
                .children
                .iter()
                .filter_map(|&c| match &self.nodes[c].data {
                    Data::Text(value) => Some(value.as_str()),
                    _ => None,
                })
                .collect();
            self.style(&css, &attrs);
            return Ok(());
        }
        if VOID.contains(&tag) {
            open_tag(tag, &attrs, &mut self.out);
            return Ok(());
        }
        self.element(tag, &attrs, &node.children, at)
    }

    fn stylesheet(&mut self, attrs: &[Attr]) -> Result<(), TooComplex> {
        if get(attrs, "rel")
            .map(|rel| js_trim(rel).to_lowercase())
            .as_deref()
            != Some("stylesheet")
        {
            return Ok(());
        }
        let target = resolve_reference(self.context.path, get(attrs, "href").unwrap_or(""));
        let Some(target) = target.filter(|t| t.ends_with(".css")) else {
            return Ok(());
        };
        let resources = self.context.resources;
        let Some(css) = resources.get(&target) else {
            return Ok(());
        };
        if !self.context.stylesheets.insert(target) {
            return Ok(());
        }
        self.context.embed(css)?;
        self.style(css, &[]);
        Ok(())
    }
}

fn try_sanitize(
    source: &str,
    path: &str,
    resources: &HashMap<String, String>,
    images: &HashMap<String, String>,
) -> Result<String, TooComplex> {
    let dom = parse_document(source)?;
    let nodes = dom.nodes.borrow();
    let mut cleaner = Cleaner {
        nodes: &nodes,
        context: Context::new(path, resources, images),
        out: String::new(),
        only_svg: false,
    };
    for &child in &nodes[0].children {
        cleaner.node(child, 0)?;
    }
    Ok(cleaner.out)
}

pub fn sanitize_html(
    source: &str,
    path: &str,
    resources: &HashMap<String, String>,
    images: &HashMap<String, String>,
) -> String {
    try_sanitize(source, path, resources, images)
        .unwrap_or_else(|TooComplex| TOO_COMPLEX.to_owned())
}

fn first_svg(dom: &Dom) -> Option<usize> {
    let nodes = dom.nodes.borrow();
    let mut stack: Vec<usize> = nodes[0].children.iter().rev().copied().collect();
    while let Some(at) = stack.pop() {
        if let Data::Element { name, .. } = &nodes[at].data {
            if &*name.local == "svg" && &*name.ns == SVG {
                return Some(at);
            }
            stack.extend(nodes[at].children.iter().rev());
        }
    }
    None
}

pub fn sanitize_svg(source: &str) -> Option<String> {
    let dom = parse_document(source).ok()?;
    let svg = first_svg(&dom)?;
    let nodes = dom.nodes.borrow();
    let empty = HashMap::new();
    let mut cleaner = Cleaner {
        nodes: &nodes,
        context: Context::new("image.svg", &empty, &empty),
        out: String::new(),
        only_svg: true,
    };
    let Data::Element { attrs, .. } = &nodes[svg].data else {
        return None;
    };
    let mut attrs = svg_attributes("svg", attrs);
    if !attrs
        .iter()
        .any(|a| a.name == "xmlns" && a.prefix.is_none())
    {
        attrs.insert(0, plain("xmlns", SVG));
    }
    cleaner
        .element("svg", &attrs, &nodes[svg].children, svg)
        .ok()?;
    Some(cleaner.out.replace("&nbsp;", "&#160;"))
}
