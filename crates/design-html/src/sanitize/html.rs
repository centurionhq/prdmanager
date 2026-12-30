//! `sanitize.ts`: the tree of a screen written out again with only what is allowed.

use std::collections::{BTreeMap, HashMap, HashSet};

use base64::Engine as _;

use super::css::{sanitize_css, FRAGMENT, SAFE_DATA_URL};
use super::{has, HTML_ELEMENTS, SVG_ELEMENTS};
use crate::dom::{attribute, Attr, Data, Document, ElementRef, HTML, ROOT, SVG};
use crate::js::{self, regex};
use crate::parse::{parse_document, TooComplex};
use crate::paths::{resolve_design_reference, resolve_image_reference};
use crate::serialize::{open_tag, text, VOID};

/// `path → content` of the design's files, or of its attached images.
pub type Files = BTreeMap<String, String>;

const ANIMATION_ELEMENTS: &str = "animate animateMotion animateTransform set mpath";
const ANIMATABLE: &str = "color cx cy d dx dy fill fill-opacity flood-color flood-opacity fx fy height offset opacity points r rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity stroke-width transform viewBox width x x1 x2 y y1 y2";
const ANIMATION_ATTRIBUTES: &str = "accumulate additive attributeName attributeType begin by calcMode dur end fill from id keyPoints keySplines keyTimes max min path repeatCount repeatDur restart rotate to type values";
const HTML_ATTRIBUTES: &str = "accept alt autocomplete checked cite class cols colspan datetime dir disabled for headers height hidden high id inputmode label lang list low max maxlength min minlength multiple name open optimum pattern placeholder readonly required reversed role rows rowspan scope selected size span spellcheck start step style tabindex title translate type value width wrap";
const SVG_ATTRIBUTES: &str = "aria-hidden aria-label class clip-path clip-rule clipPathUnits color cx cy d dominant-baseline dx dy fill fill-opacity fill-rule filter flood-color flood-opacity font-family font-size font-weight focusable fx fy gradientTransform gradientUnits height id in in2 letter-spacing marker-end marker-mid marker-start markerHeight markerUnits markerWidth mask maskUnits mode offset opacity operator orient patternTransform patternUnits points preserveAspectRatio r refX refY result role rx ry stdDeviation stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width style text-anchor transform type values vector-effect viewBox width x x1 x2 xmlns y y1 y2";
const MAX_TOTAL_BYTES: usize = 5 * 1024 * 1024;
const MAX_ATTACHED_BYTES: usize = 16 * 1024 * 1024;
/// What is served instead of a screen that is too complex to clean.
pub const TOO_COMPLEX: &str = "<!DOCTYPE html><html><head></head><body><p>Este diseño es demasiado complejo para mostrarlo.</p></body></html>";

regex!(DATA_NAME, r"\A(data|aria)-[a-z0-9_.-]+\z");
regex!(SCRIPT_URL, r"(?i-u:(javascript|vbscript|data):)");

struct Context<'a> {
    path: &'a str,
    resources: &'a Files,
    images: &'a Files,
    bytes: usize,
    attached: usize,
    stylesheets: HashSet<String>,
    svgs: HashMap<String, String>,
}

impl<'a> Context<'a> {
    fn new(path: &'a str, resources: &'a Files, images: &'a Files) -> Self {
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
        if SAFE_DATA_URL.is_match(js::trim(value)) {
            return Ok(Some(js::trim(value).to_owned()));
        }
        if let Some(image) =
            resolve_image_reference(self.path, value).and_then(|p| self.images.get(&p))
        {
            self.attached += image.len();
            return if self.attached > MAX_ATTACHED_BYTES {
                Err(TooComplex)
            } else {
                Ok(Some(image.clone()))
            };
        }
        let Some(target) =
            resolve_design_reference(self.path, value).filter(|t| t.ends_with(".svg"))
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
        let href = |value: &str| Attr::plain("href", value);
        if FRAGMENT.is_match(js::trim(value)) {
            return vec![href(js::trim(value))];
        }
        match resolve_design_reference(self.path, value) {
            Some(target) if target.ends_with(".html") && self.resources.contains_key(&target) => {
                vec![href("#"), Attr::plain("data-cn-href", &target)]
            }
            _ => vec![href("#")],
        }
    }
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
            // `data-cn-href` is this module's own: the design cannot bring one.
            "href" | "data-cn-href" => {}
            "src" => {
                let source = if tag == "img" {
                    context.image_source(value)?
                } else {
                    None
                };
                kept.extend(source.map(|s| Attr::plain(name, &s)));
            }
            "style" => kept.push(Attr::plain(name, &sanitize_css(value))),
            _ if has(HTML_ATTRIBUTES, name) || DATA_NAME.is_match(name) => {
                kept.push(attribute.clone());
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
                    .is_match(js::trim(&attribute.value))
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
            (has(allowed, name) || data).then(|| Attr::plain(name, &sanitize_css(&attribute.value)))
        })
        .collect()
}

fn unsafe_animation(tag: &str, attrs: &[Attr]) -> bool {
    if !has(ANIMATION_ELEMENTS, tag) || tag == "mpath" {
        return false;
    }
    match attribute(attrs, "attributeName") {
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
    document: &'n Document,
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
        let document = self.document;
        let node = &document.nodes[at];
        let (name, attrs) = match &node.data {
            Data::Text(value) => {
                let in_svg_style = self.only_svg
                    && matches!(&self.document.nodes[parent].data, Data::Element { name, .. } if &*name.local == "style");
                if in_svg_style {
                    text(
                        &sanitize_css(value),
                        &self.document.nodes[parent],
                        &mut self.out,
                    );
                } else {
                    text(value, &self.document.nodes[parent], &mut self.out);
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
                .filter_map(|&c| match &document.nodes[c].data {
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
        if attribute(attrs, "rel")
            .map(|rel| js::trim(rel).to_lowercase())
            .as_deref()
            != Some("stylesheet")
        {
            return Ok(());
        }
        let target =
            resolve_design_reference(self.context.path, attribute(attrs, "href").unwrap_or(""));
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
    resources: &Files,
    images: &Files,
) -> Result<String, TooComplex> {
    let document = parse_document(source)?;
    let mut cleaner = Cleaner {
        document: &document,
        context: Context::new(path, resources, images),
        out: String::new(),
        only_svg: false,
    };
    for &child in &document.nodes[ROOT].children {
        cleaner.node(child, ROOT)?;
    }
    Ok(cleaner.out)
}

/// The HTML to serve for the design file at `path`, standing alone.
#[must_use]
pub fn sanitize_html(source: &str, path: &str, resources: &Files, images: &Files) -> String {
    try_sanitize(source, path, resources, images)
        .unwrap_or_else(|TooComplex| TOO_COMPLEX.to_owned())
}

/// An uploaded SVG rebuilt from the same allowlist as the SVG of a screen, as a standalone XML image; `None`
/// if it holds none or is too complex to clean.
#[must_use]
pub fn sanitize_svg(source: &str) -> Option<String> {
    let document = parse_document(source).ok()?;
    let svg = document.descendants(ROOT).into_iter().find(|&at| {
        matches!(
            document.element(at),
            Some(ElementRef {
                tag: "svg",
                ns: SVG,
                ..
            })
        )
    })?;
    let empty = Files::new();
    let mut cleaner = Cleaner {
        document: &document,
        context: Context::new("image.svg", &empty, &empty),
        out: String::new(),
        only_svg: true,
    };
    let mut attrs = svg_attributes("svg", document.attrs(svg));
    if !attrs
        .iter()
        .any(|a| a.name == "xmlns" && a.prefix.is_none())
    {
        attrs.insert(0, Attr::plain("xmlns", SVG));
    }
    cleaner
        .element("svg", &attrs, &document.nodes[svg].children, svg)
        .ok()?;
    // XML knows no `&nbsp;`, which the HTML serializer writes.
    Some(cleaner.out.replace("&nbsp;", "&#160;"))
}
