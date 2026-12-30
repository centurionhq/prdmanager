//! Port of `export/pdf.ts`: a deck, a slide per page at 1280×720; anything else, its first screen on as many
//! pages as it takes. Our rules go after the design's own, so it cannot decide how many pages there are.

use crate::deck::slide_notes;
use crate::page::{at_end_of_body, standalone};
use crate::{Design, Error};

/// Every slide at its size and in its place, whatever the design says; the design keeps how a slide lays out.
pub const DECK_CSS: &str = "@page { size: 1280px 720px; margin: 0 }
html, body { display:block!important; margin:0!important; padding:0!important; border:0!important; width:1280px!important; height:auto!important; min-height:0!important; max-height:none!important; overflow:visible!important; transform:none!important; zoom:1!important; columns:auto!important }
body > :not(section.slide), body::before, body::after { display:none!important }
body > section.slide { width:1280px!important;height:720px!important; min-width:0!important; min-height:0!important; max-width:none!important; max-height:none!important; box-sizing:border-box!important; margin:0!important; border-radius:0!important; position:relative!important; inset:auto!important; float:none!important; transform:none!important; translate:none!important; scale:none!important; rotate:none!important; zoom:1!important; opacity:1!important; visibility:visible!important; overflow:hidden!important; contain:paint; break-before:auto!important; break-inside:avoid!important; break-after:page!important }
body > section.slide:last-of-type { break-after:auto!important }
aside.notes { display:none!important }
* { -webkit-print-color-adjust:exact!important; print-color-adjust:exact!important }";

/// A document's paper, which its own `@page` overrides.
const PAPER_CSS: &str = "@page { size: A4; margin: 0 }\n* { -webkit-print-color-adjust:exact; print-color-adjust:exact }";

/// The deck's screen as it stands alone, without speaker notes, and the notes of its slides.
///
/// # Errors
/// [`Error::NoSlides`], [`Error::TooManySlides`], or a screen that cannot be made.
pub fn deck_screen(design: &Design) -> Result<(String, Vec<String>), Error> {
    let entry = design.entry()?;
    // The notes are read from the page that has them, and drawn from the one that does not.
    let notes = slide_notes(&standalone(design, entry, false)?)?;
    Ok((standalone(design, entry, true)?, notes))
}

/// The page that is printed, and what to tell of it.
///
/// # Errors
/// As [`deck_screen`].
pub fn printable(design: &Design) -> Result<(String, Vec<String>), Error> {
    if design.deck {
        let (html, _) = deck_screen(design)?;
        let page = at_end_of_body(&html, &format!("<style>{DECK_CSS}</style>"))?;
        return Ok((page, Vec::new()));
    }
    let entry = design.entry()?;
    let html = standalone(design, entry, false)?.replacen(
        "<head>",
        &format!("<head><style>{PAPER_CSS}</style>"),
        1,
    );
    let others = design.screens().len() - 1;
    let notes = (others > 0).then(|| {
        format!("El PDF es de la pantalla {entry}; las otras {others} pantallas del diseño no van.")
    });
    Ok((html, notes.into_iter().collect()))
}
