//! Whether a screen fits a 375 px wide phone (PRD-057, WO-1420), measured on the page as it is laid out: a
//! picture that was cut cannot tell. A script of ours, the only one the page's policy lets run, reads it
//! inside the isolated renderer, as for the PPTX. What comes back is bounded before it is believed, and
//! whatever goes wrong is [`Narrow::NotChecked`], never a screen that fits.

use serde::Deserialize;

use crate::page::{at_end_of_body, standalone, POLICY};
use crate::pptx::nonce;
use crate::render::{Cancel, Draw};
use crate::{Design, Error};

const SCRIPT: &str = include_str!("narrow.js");
pub const NARROW_WIDTH: u32 = 375;
const HEIGHT: u32 = 812;
const MAX_HTML_BYTES: usize = 8_000_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Narrow {
    Fits,
    /// What reaches past the right edge, outermost first; empty when only the page's own width tells.
    Overflows(Vec<Offender>),
    /// It could not be measured.
    NotChecked,
}

/// An element as it can be told to the designer. Its words come from the design: data, never instructions.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Offender {
    /// `tag#id.class`.
    pub element: String,
    /// Its `data-cn-id`.
    pub id: Option<String>,
    /// How far right it reaches, in pixels.
    pub right: i64,
}

#[derive(Deserialize)]
struct Answer {
    viewport: u32,
    width: u32,
    offenders: Vec<Offender>,
}

/// The screen at `path`, laid out 375 px wide.
#[must_use]
pub fn narrow(renderer: &dyn Draw, design: &Design, path: &str, cancel: &Cancel) -> Narrow {
    read(renderer, design, path, cancel).map_or(Narrow::NotChecked, |answer| {
        if answer.width > NARROW_WIDTH || !answer.offenders.is_empty() {
            Narrow::Overflows(answer.offenders)
        } else {
            Narrow::Fits
        }
    })
}

fn read(renderer: &dyn Draw, design: &Design, path: &str, cancel: &Cancel) -> Option<Answer> {
    let nonce = nonce().ok()?;
    let page = scripted(design, path, &nonce).ok()?;
    if page.len() > MAX_HTML_BYTES {
        return None;
    }
    let tree = renderer.dom(&page, NARROW_WIDTH, HEIGHT, cancel).ok()?;
    let opening = format!("<script id=\"{nonce}\" type=\"application/json\">");
    let (answer, _) = tree.split_once(&opening)?.1.split_once("</script>")?;
    let answer: Answer = serde_json::from_str(answer).ok()?;
    let bounded = answer.offenders.len() <= 10
        && answer.offenders.iter().all(|o| {
            o.element.chars().count() <= 120
                && o.id.as_ref().is_none_or(|id| id.chars().count() <= 120)
        });
    // A browser that laid it out at another width measured something else.
    (bounded && answer.viewport == NARROW_WIDTH).then_some(answer)
}

fn scripted(design: &Design, path: &str, nonce: &str) -> Result<String, Error> {
    let html = standalone(design, path, design.deck)?;
    let policy = POLICY.replacen(
        "default-src 'none';",
        &format!("default-src 'none'; script-src 'nonce-{nonce}';"),
        1,
    );
    at_end_of_body(
        &html.replacen(POLICY, &policy, 1),
        &format!("<script nonce=\"{nonce}\">({SCRIPT})(\"{nonce}\");</script>"),
    )
}
