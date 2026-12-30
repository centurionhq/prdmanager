//! Port of `design/sanitize.ts`: the delivery sanitizer, over the tree of [`crate::dom`]. An allow list: only
//! the elements and attributes below survive, and nothing that would fetch from outside.

use std::collections::{BTreeMap, HashSet};
use std::sync::LazyLock;

use base64::{engine::general_purpose::STANDARD, Engine};
use html5ever::{ns, QualName};
use regex::{Captures, Regex};

use crate::dom::{parse, serialize, Attr, Data, Node, TooComplex};

/// `path → content`.
pub type Files = BTreeMap<String, String>;

fn words(list: &'static str) -> HashSet<&'static str> {
    list.split(' ').collect()
}

macro_rules! list {
    ($name:ident, $value:literal) => {
        static $name: LazyLock<HashSet<&'static str>> = LazyLock::new(|| words($value));
    };
}

list!(HTML_ELEMENTS, "html head body title style main header footer nav section article aside h1 h2 h3 h4 h5 h6 hgroup address p div span a br hr wbr pre code kbd samp var blockquote q cite em strong b i u s small mark sub sup del ins abbr dfn time data ruby rt rp bdi bdo ul ol li dl dt dd menu figure figcaption img picture table caption colgroup col thead tbody tfoot tr th td form fieldset legend label input textarea select option optgroup datalist button output progress meter details summary dialog search");
list!(
    ANIMATION_ELEMENTS,
    "animate animateMotion animateTransform set mpath"
);
list!(ANIMATABLE, "color cx cy d dx dy fill fill-opacity flood-color flood-opacity fx fy height offset opacity points r rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity stroke-width transform viewBox width x x1 x2 y y1 y2");
list!(ANIMATION_ATTRIBUTES, "accumulate additive attributeName attributeType begin by calcMode dur end fill from id keyPoints keySplines keyTimes max min path repeatCount repeatDur restart rotate to type values");
list!(SVG_ELEMENTS, "animate animateMotion animateTransform set mpath svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop pattern clipPath mask marker title desc filter feGaussianBlur feOffset feMerge feMergeNode feFlood feComposite feColorMatrix feDropShadow feBlend");
list!(HTML_ATTRIBUTES, "accept alt autocomplete checked cite class cols colspan datetime dir disabled for headers height hidden high id inputmode label lang list low max maxlength min minlength multiple name open optimum pattern placeholder readonly required reversed role rows rowspan scope selected size span spellcheck start step style tabindex title translate type value width wrap");
list!(SVG_ATTRIBUTES, "aria-hidden aria-label class clip-path clip-rule clipPathUnits color cx cy d dominant-baseline dx dy fill fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-weight focusable fx fy gradientTransform gradientUnits height id in in2 letter-spacing marker-end marker-mid marker-start markerHeight markerUnits markerWidth mask maskUnits mode offset opacity operator orient patternTransform patternUnits points preserveAspectRatio r refX refY result role rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width style text-anchor transform type values vector-effect viewBox width x x1 x2 xmlns y y1 y2");

const MAX_ATTACHED_BYTES: usize = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES: usize = 5 * 1024 * 1024;

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a constant pattern")
}

static SAFE_DATA_URL: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^data:(image/(png|jpeg|gif|webp|svg\+xml|avif)|font/(woff2?|ttf|otf))[;,]")
});
static FRAGMENT: LazyLock<Regex> = LazyLock::new(|| re(r"^#[A-Za-z0-9_\-.:]*$"));
static SEGMENT: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z0-9_][A-Za-z0-9._-]*$"));
static IMAGE_PATH: LazyLock<Regex> =
    LazyLock::new(|| re(r"^assets/[A-Za-z0-9_][A-Za-z0-9._-]{0,120}\.(png|jpg|gif|webp|svg)$"));
static ESCAPE: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)\\(?:([0-9a-f]{1,6})[ \t\n]?|([^\n]))"));
static IMPORT: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)@import(?-u:\b)[^;]*;?"));
static IMAGE_SET: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)image-set\("));
static OPENING: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)url\("));
static URL_FUNCTION: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r#"(?i)^url\([ \t\n\r\f]{0,16}(?:"([^"\\\n\r\f]*)"|'([^'\\\n\r\f]*)'|([^"'()\\ \t\n\r\f]*))[ \t\n\r\f]{0,16}\)"#,
    )
});
static DATA_PREFIXED: LazyLock<Regex> = LazyLock::new(|| re(r"^(data|aria)-[a-z0-9_.-]+$"));
static SVG_DATA: LazyLock<Regex> = LazyLock::new(|| re(r"^data-[a-z0-9_.-]+$"));
static SCHEME: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(javascript|vbscript|data):"));

fn is_design_path(path: &str) -> bool {
    let segments: Vec<&str> = path.split('/').collect();
    path.len() <= 200
        && segments.len() <= 6
        && segments.iter().all(|s| SEGMENT.is_match(s))
        && ["html", "css", "svg", "md", "json", "txt"]
            .iter()
            .any(|e| segments[segments.len() - 1].ends_with(&format!(".{e}")))
}

fn resolve_reference(from: &str, reference: &str) -> Option<String> {
    let bare = reference
        .trim()
        .split(['?', '#'])
        .next()
        .unwrap_or_default();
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
            other => segments.push(other),
        }
    }
    Some(segments.join("/")).filter(|p| is_design_path(p))
}

fn resolve_image(from: &str, reference: &str) -> Option<String> {
    let bare = reference.trim();
    let path = if from.contains('/') {
        bare
    } else {
        bare.strip_prefix("./").unwrap_or(bare)
    };
    IMAGE_PATH.is_match(path).then(|| path.to_owned())
}

fn unescape_names(css: &str) -> String {
    ESCAPE
        .replace_all(css, |found: &Captures| {
            let character = match found.get(1) {
                Some(hex) => char::from_u32(
                    u32::from_str_radix(hex.as_str(), 16)
                        .unwrap_or(0)
                        .min(0x10_ffff),
                ),
                None => found[2].chars().next(),
            };
            match character {
                Some(c) if c.is_ascii_alphabetic() || c == '-' => c.to_string(),
                _ => found[0].to_owned(),
            }
        })
        .into_owned()
}

#[must_use]
pub fn sanitize_css(css: &str) -> String {
    let unescaped = unescape_names(css);
    let without = IMPORT.replace_all(&unescaped, " ");
    let named = IMAGE_SET.replace_all(&without, "removed(");
    let mut result = String::new();
    let (mut copied, mut from) = (0, 0);
    while let Some(found) = OPENING.find_at(&named, from) {
        let whole = URL_FUNCTION.captures(&named[found.start()..]);
        let target = whole
            .as_ref()
            .and_then(|w| w.get(1).or_else(|| w.get(2)).or_else(|| w.get(3)))
            .map_or("", |m| m.as_str().trim());
        let end = whole.as_ref().map(|w| found.start() + w[0].len());
        if let Some(end) = end {
            if SAFE_DATA_URL.is_match(target) || FRAGMENT.is_match(target) {
                from = end;
                continue;
            }
        }
        result.push_str(&named[copied..found.start()]);
        result.push_str(if end.is_some() {
            "url(\"\")"
        } else {
            "removed("
        });
        copied = end.unwrap_or(found.end());
        from = copied;
    }
    result.push_str(&named[copied..]);
    result.replace("</", "<\\/")
}

struct Context<'a> {
    path: &'a str,
    resources: &'a Files,
    images: &'a Files,
    bytes: usize,
    attached: usize,
    stylesheets: HashSet<String>,
}

impl Context<'_> {
    fn embed(&mut self, content: &str) -> Result<(), TooComplex> {
        self.bytes += content.len();
        (self.bytes <= MAX_TOTAL_BYTES)
            .then_some(())
            .ok_or(TooComplex)
    }

    fn image_source(&mut self, value: &str) -> Result<Option<String>, TooComplex> {
        if SAFE_DATA_URL.is_match(value.trim()) {
            return Ok(Some(value.trim().to_owned()));
        }
        if let Some(image) = resolve_image(self.path, value).and_then(|p| self.images.get(&p)) {
            self.attached += image.len();
            return if self.attached > MAX_ATTACHED_BYTES {
                Err(TooComplex)
            } else {
                Ok(Some(image.clone()))
            };
        }
        let Some(content) = resolve_reference(self.path, value)
            .filter(|t| t.ends_with(".svg"))
            .and_then(|t| self.resources.get(&t))
        else {
            return Ok(None);
        };
        let source = format!("data:image/svg+xml;base64,{}", STANDARD.encode(content));
        self.embed(&source)?;
        Ok(Some(source))
    }

    fn links(&self, value: &str) -> Vec<Attr> {
        if FRAGMENT.is_match(value.trim()) {
            return vec![plain("href", value.trim())];
        }
        match resolve_reference(self.path, value) {
            Some(target) if target.ends_with(".html") && self.resources.contains_key(&target) => {
                vec![plain("href", "#"), plain("data-cn-href", &target)]
            }
            _ => vec![plain("href", "#")],
        }
    }
}

fn plain(name: &str, value: &str) -> Attr {
    Attr {
        prefix: String::new(),
        ns: String::new(),
        name: name.to_owned(),
        value: value.to_owned(),
    }
}

fn html_attributes(
    tag: &str,
    attrs: &[Attr],
    context: &mut Context,
) -> Result<Vec<Attr>, TooComplex> {
    let mut kept = Vec::new();
    for a in attrs {
        if !a.prefix.is_empty() {
            continue;
        }
        match a.name.as_str() {
            "href" if tag == "a" => kept.extend(context.links(&a.value)),
            "src" if tag == "img" => {
                kept.extend(context.image_source(&a.value)?.map(|s| plain("src", &s)));
            }
            "href" | "src" | "data-cn-href" => {}
            "style" => kept.push(plain("style", &sanitize_css(&a.value))),
            name if HTML_ATTRIBUTES.contains(name) || DATA_PREFIXED.is_match(name) => {
                kept.push(a.clone());
            }
            _ => {}
        }
    }
    Ok(kept)
}

fn svg_attributes(tag: &str, attrs: &[Attr]) -> Vec<Attr> {
    let allowed = if ANIMATION_ELEMENTS.contains(tag) {
        &*ANIMATION_ATTRIBUTES
    } else {
        &*SVG_ATTRIBUTES
    };
    attrs
        .iter()
        .filter_map(|a| {
            if a.name == "href" {
                return FRAGMENT.is_match(a.value.trim()).then(|| a.clone());
            }
            if a.prefix == "xmlns" {
                return Some(a.clone());
            }
            if !a.prefix.is_empty() {
                return None;
            }
            let data = SVG_DATA.is_match(&a.name) && !a.name.starts_with("data-cn-href");
            (allowed.contains(a.name.as_str()) || data).then(|| Attr {
                prefix: String::new(),
                ns: String::new(),
                name: a.name.clone(),
                value: sanitize_css(&a.value),
            })
        })
        .collect()
}

fn attribute<'a>(attrs: &'a [Attr], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|a| a.name == name)
        .map(|a| a.value.as_str())
}

fn is_unsafe_animation(tag: &str, attrs: &[Attr]) -> bool {
    if !ANIMATION_ELEMENTS.contains(tag) || tag == "mpath" {
        return false;
    }
    match attribute(attrs, "attributeName") {
        Some(target) => {
            let fine = if tag == "animateTransform" {
                target == "transform"
            } else {
                ANIMATABLE.contains(target)
            };
            if !fine {
                return true;
            }
        }
        None if tag != "animateMotion" => return true,
        None => {}
    }
    attrs.iter().any(|a| {
        matches!(a.name.as_str(), "from" | "to" | "by" | "values")
            && SCHEME.is_match(&a.value.chars().filter(|&c| c > ' ').collect::<String>())
    })
}

fn text_of(nodes: &[Node], node: usize) -> String {
    nodes[node]
        .children
        .iter()
        .filter_map(|&c| {
            if let Data::Text(t) = &nodes[c].data {
                Some(t.as_str())
            } else {
                None
            }
        })
        .collect()
}

/// Rewrites `node` in place; `false` when it goes.
fn clean(nodes: &mut Vec<Node>, node: usize, context: &mut Context) -> Result<bool, TooComplex> {
    let (name, attrs): (QualName, Vec<Attr>) = match &nodes[node].data {
        Data::Text(_) | Data::Doctype => return Ok(true),
        Data::Comment | Data::Document => return Ok(false),
        Data::Element { name, attrs } => (name.clone(), attrs.clone()),
    };
    let tag: &str = &name.local;
    let mut css = None;
    let attrs = if name.ns == ns!(svg) {
        if !SVG_ELEMENTS.contains(tag) || is_unsafe_animation(tag, &attrs) {
            return Ok(false);
        }
        svg_attributes(tag, &attrs)
    } else if name.ns != ns!(html) {
        return Ok(false);
    } else if tag == "link" {
        // A stylesheet of the design becomes a `<style>`; every other `<link>` is a request out.
        if attribute(&attrs, "rel").map(|r| r.trim().to_lowercase()) != Some("stylesheet".into()) {
            return Ok(false);
        }
        let target = resolve_reference(context.path, attribute(&attrs, "href").unwrap_or_default());
        let Some((sheet, rules)) = target
            .filter(|t| t.ends_with(".css"))
            .and_then(|t| context.resources.get(&t).map(|c| (t, c)))
        else {
            return Ok(false);
        };
        if !context.stylesheets.insert(sheet) {
            return Ok(false);
        }
        context.embed(rules)?;
        css = Some(rules.clone());
        Vec::new()
    } else if tag == "meta" {
        let viewport = attrs
            .iter()
            .any(|a| a.name == "name" && a.value.to_lowercase() == "viewport");
        return Ok(attrs.iter().all(|a| {
            if viewport {
                a.name == "name" || a.name == "content"
            } else {
                a.name == "charset"
            }
        }));
    } else if !HTML_ELEMENTS.contains(tag) {
        return Ok(false);
    } else {
        if tag == "style" {
            css = Some(text_of(nodes, node));
        }
        html_attributes(tag, &attrs, context)?
    };
    if let Some(css) = css {
        nodes.push(Node::text(sanitize_css(&css)));
        let text = nodes.len() - 1;
        let style = QualName::new(None, name.ns.clone(), "style".into());
        nodes[node].data = Data::Element { name: style, attrs };
        nodes[node].children = vec![text];
        return Ok(true);
    }
    nodes[node].data = Data::Element { name, attrs };
    clean_children(nodes, node, context)?;
    Ok(true)
}

fn clean_children(
    nodes: &mut Vec<Node>,
    node: usize,
    context: &mut Context,
) -> Result<(), TooComplex> {
    let mut kept = Vec::new();
    for child in std::mem::take(&mut nodes[node].children) {
        if clean(nodes, child, context)? {
            kept.push(child);
        }
    }
    nodes[node].children = kept;
    Ok(())
}

/// The cleaned tree of the design file at `path`, its root at 0.
///
/// # Errors
/// [`TooComplex`] when the screen or what it embeds passes a limit.
pub fn sanitized_tree(
    html: &str,
    path: &str,
    resources: &Files,
    images: &Files,
) -> Result<Vec<Node>, TooComplex> {
    let mut nodes = parse(html)?.into_nodes();
    let mut context = Context {
        path,
        resources,
        images,
        bytes: 0,
        attached: 0,
        stylesheets: HashSet::new(),
    };
    clean_children(&mut nodes, 0, &mut context)?;
    Ok(nodes)
}

/// The files of the design that serving the screen at `path` may embed.
#[must_use]
pub fn embedded_references(html: &str, path: &str) -> HashSet<String> {
    let Ok(dom) = parse(html) else {
        return HashSet::new();
    };
    let nodes = dom.nodes();
    let mut found = HashSet::new();
    let mut stack = vec![0];
    while let Some(node) = stack.pop() {
        if let Data::Element { name, attrs } = &nodes[node].data {
            let wanted = match &*name.local {
                "link" => Some("href"),
                "img" => Some("src"),
                _ => None,
            };
            if let Some(value) = wanted.and_then(|w| attribute(attrs, w)) {
                found.extend(resolve_image(path, value).or_else(|| resolve_reference(path, value)));
            }
        }
        stack.extend(&nodes[node].children);
    }
    found
}

/// An SVG rebuilt from the allowlist; `None` if the source holds none.
#[must_use]
pub fn sanitize_svg(source: &str) -> Option<String> {
    fn only_svg(nodes: &mut Vec<Node>, node: usize) {
        let style =
            matches!(&nodes[node].data, Data::Element { name, .. } if &*name.local == "style");
        let mut kept = std::mem::take(&mut nodes[node].children);
        kept.retain(
            |&c| !matches!(&nodes[c].data, Data::Element { name, .. } if name.ns != ns!(svg)),
        );
        for &child in &kept {
            match &mut nodes[child].data {
                Data::Text(text) if style => *text = sanitize_css(text),
                Data::Element { .. } => only_svg(nodes, child),
                _ => {}
            }
        }
        nodes[node].children = kept;
    }

    let mut nodes = parse(source).ok()?.into_nodes();
    let mut stack = vec![0];
    while let Some(node) = stack.pop() {
        if matches!(&nodes[node].data, Data::Element { name, .. } if name.ns == ns!(svg) && &*name.local == "svg")
        {
            let (files, images) = (Files::new(), Files::new());
            let mut context = Context {
                path: "image.svg",
                resources: &files,
                images: &images,
                bytes: 0,
                attached: 0,
                stylesheets: HashSet::new(),
            };
            if !clean(&mut nodes, node, &mut context).ok()? {
                return None;
            }
            only_svg(&mut nodes, node);
            if let Data::Element { attrs, .. } = &mut nodes[node].data {
                if !attrs
                    .iter()
                    .any(|a| a.name == "xmlns" && a.prefix.is_empty())
                {
                    attrs.insert(0, plain("xmlns", "http://www.w3.org/2000/svg"));
                }
            }
            nodes[0].children = vec![node];
            let mut out = String::new();
            serialize(&nodes, 0, false, &mut out);
            return Some(out.replace("&nbsp;", "&#160;"));
        }
        stack.extend(nodes[node].children.iter().rev());
    }
    None
}
