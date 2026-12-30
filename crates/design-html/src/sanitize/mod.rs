//! The second barrier of a design's preview (ADR-013 D5): the served HTML is rebuilt from an allowlist. Only
//! known elements and attributes survive, nothing points outside the design, and the design's own stylesheets
//! and images are embedded. The source stored in the design is never touched.

mod css;
mod html;

use std::collections::HashSet;

use crate::parse::parse_document;
use crate::paths::{resolve_design_reference, resolve_image_reference};

pub use css::sanitize_css;
pub(crate) use css::unescape_names;
pub use html::{sanitize_html, sanitize_svg, Files, TOO_COMPLEX};

/// The only elements of HTML a design can show.
pub const HTML_ELEMENTS: &str = "html head body title style main header footer nav section article aside h1 h2 h3 h4 h5 h6 hgroup address p div span a br hr wbr pre code kbd samp var blockquote q cite em strong b i u s small mark sub sup del ins abbr dfn time data ruby rt rp bdi bdo ul ol li dl dt dd menu figure figcaption img picture table caption colgroup col thead tbody tfoot tr th td form fieldset legend label input textarea select option optgroup datalist button output progress meter details summary dialog search";
/// The only elements of a drawing: shapes, text, paint and the animations checked apart.
pub const SVG_ELEMENTS: &str = "animate animateMotion animateTransform set mpath svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop pattern clipPath mask marker title desc filter feGaussianBlur feOffset feMerge feMergeNode feFlood feComposite feColorMatrix feDropShadow feBlend";

/// Whether `word` is one of a list separated by spaces.
pub(crate) fn has(list: &str, word: &str) -> bool {
    !word.is_empty() && list.split(' ').any(|w| w == word)
}

/// The files of the design that serving the screen at `path` may embed: the only ones to read.
#[must_use]
pub fn embedded_references(source: &str, path: &str) -> Vec<String> {
    let Ok(document) = parse_document(source) else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut references = Vec::new();
    for at in document.descendants(crate::dom::ROOT) {
        let Some(element) = document.element(at) else {
            continue;
        };
        let name = match element.tag {
            "link" => "href",
            "img" => "src",
            _ => continue,
        };
        let Some(value) = crate::dom::attribute(element.attrs, name).filter(|v| !v.is_empty())
        else {
            continue;
        };
        let target =
            resolve_image_reference(path, value).or_else(|| resolve_design_reference(path, value));
        if let Some(target) = target {
            if seen.insert(target.clone()) {
                references.push(target);
            }
        }
    }
    references
}
