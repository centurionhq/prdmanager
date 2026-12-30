//! Port of `produce` in `export/export-job.ts`: one format of one design, as a file with its name and notes.

use std::borrow::Cow;

use unicode_normalization::UnicodeNormalization;

use crate::archive::design_zip;
use crate::page::standalone;
use crate::render::{Cancel, Draw};
use crate::{handoff, pdf, pptx, react, Design, Error};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Png,
    Html,
    Pdf,
    Pptx,
    Zip,
    React,
    Handoff,
    Webm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Viewport {
    #[default]
    Desktop,
    Tablet,
    Mobile,
}

impl Viewport {
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::Tablet => "tablet",
            Self::Mobile => "mobile",
        }
    }

    #[must_use]
    pub fn size(self) -> (u32, u32) {
        match self {
            Self::Desktop => (1440, 900),
            Self::Tablet => (834, 1112),
            Self::Mobile => (375, 812),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Request {
    pub format: Format,
    /// One screen, for PNG, HTML, React and video; the entry one if not said.
    pub screen: Option<String>,
    pub viewport: Viewport,
}

impl Request {
    #[must_use]
    pub fn new(format: Format) -> Self {
        Self {
            format,
            screen: None,
            viewport: Viewport::default(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Exported {
    pub file_name: String,
    pub media_type: &'static str,
    pub content: Vec<u8>,
    /// What the person is told about the file.
    pub notes: Vec<String>,
}

/// A file name from a title: plain ASCII, lower case, dashes.
#[must_use]
pub fn file_name(title: &str, extension: &str, suffix: &str) -> String {
    let plain: String = title
        .nfd()
        .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase();
    let slug = plain
        .split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let slug: String = slug.chars().take(80).collect();
    let slug = if slug.is_empty() { "diseno" } else { &slug };
    format!("{slug}{suffix}.{extension}")
}

/// The design with only the screen asked for, and that screen's path.
fn only<'a>(design: &'a Design, screen: Option<&str>) -> Result<(Cow<'a, Design>, String), Error> {
    let Some(screen) = screen else {
        let entry = design.entry()?.to_owned();
        return Ok((Cow::Borrowed(design), entry));
    };
    if !design.files.contains_key(screen) || !screen.ends_with(".html") {
        return Err(Error::NoScreen);
    }
    let mut chosen = design.clone();
    chosen
        .files
        .retain(|path, _| !path.ends_with(".html") || path == screen);
    Ok((Cow::Owned(chosen), screen.to_owned()))
}

fn file(
    design: &Design,
    (extension, media_type): (&str, &'static str),
    content: Vec<u8>,
    notes: Vec<String>,
) -> Exported {
    Exported {
        file_name: file_name(&design.title, extension, ""),
        media_type,
        content,
        notes,
    }
}

fn png(
    renderer: &dyn Draw,
    design: &Design,
    request: &Request,
    cancel: &Cancel,
) -> Result<Exported, Error> {
    let (chosen, screen) = only(design, request.screen.as_deref())?;
    let (width, height) = request.viewport.size();
    let page = standalone(&chosen, &screen, design.deck)?;
    let content = renderer.png(&page, width, height, cancel)?;
    let mut notes = vec![format!(
        "La imagen muestra la primera pantalla de {width}×{height} px; lo que queda más abajo no entra."
    )];
    let others = design.screens().len() - 1;
    if others > 0 {
        notes.push(format!(
            "Se dibujó {screen}; las otras {others} pantallas se exportan por separado."
        ));
    }
    Ok(Exported {
        file_name: file_name(
            &design.title,
            "png",
            &format!("-{}", request.viewport.name()),
        ),
        media_type: "image/png",
        content,
        notes,
    })
}

fn html(design: &Design, screen: Option<&str>) -> Result<Exported, Error> {
    let (chosen, _) = only(design, screen)?;
    let entry = chosen.entry()?;
    let content = standalone(&chosen, entry, chosen.deck)?;
    let others = chosen.screens().len() - 1;
    let notes = (others > 0).then(|| {
        format!("Se exportó la pantalla {entry}; las otras {others} pantallas del diseño no van en este archivo.")
    });
    Ok(file(
        design,
        ("html", "text/html; charset=utf-8"),
        content.into_bytes(),
        notes.into_iter().collect(),
    ))
}

const ZIP: (&str, &str) = ("zip", "application/zip");

/// Makes the file asked for. It blocks while the browser draws; an async caller runs it on a blocking thread.
///
/// # Errors
/// [`Error`], whose code is the one Node records for the same refusal.
pub fn export(
    renderer: &dyn Draw,
    design: &Design,
    request: &Request,
    cancel: &Cancel,
) -> Result<Exported, Error> {
    let screen = request.screen.as_deref();
    match request.format {
        Format::Png => png(renderer, design, request, cancel),
        Format::Html => html(design, screen),
        Format::React => {
            let (code, notes) = react::component(&only(design, screen)?.0)?;
            let kind = ("tsx", "text/plain; charset=utf-8");
            Ok(file(design, kind, code.into_bytes(), notes))
        }
        Format::Zip => {
            let (content, notes) = design_zip(design)?;
            Ok(file(design, ZIP, content, notes))
        }
        Format::Handoff => {
            let (content, notes) = handoff::package(design)?;
            let mut made = file(design, ZIP, content, notes);
            made.file_name = file_name(&design.title, "zip", "-entrega");
            Ok(made)
        }
        Format::Pdf => {
            let (page, notes) = pdf::printable(design)?;
            let content = renderer.pdf(&page, cancel)?;
            Ok(file(design, ("pdf", "application/pdf"), content, notes))
        }
        Format::Pptx => {
            if !design.deck {
                return Err(Error::NotADeck);
            }
            let (content, notes) = pptx::export(renderer, design, cancel)?;
            let kind = (
                "pptx",
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            );
            Ok(file(design, kind, content, notes))
        }
        Format::Webm => {
            let (chosen, screen) = only(design, screen)?;
            let page = standalone(&chosen, &screen, design.deck)?;
            let content = renderer.video(&page, cancel)?;
            let notes = vec![format!("Se grabó {screen} a 1280×720.")];
            Ok(file(design, ("webm", "video/webm"), content, notes))
        }
    }
}
