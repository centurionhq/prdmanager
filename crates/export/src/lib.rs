//! The exports of a design (PRD-046 SDD-155), in Rust (PRD-050 R6, WO-1362): a port of
//! `packages/server/src/export` that gives the same files and the same notes as Node.
//!
//! A design is untrusted. Its pages are sanitized here and only ever drawn by [`render::Renderer`], inside
//! `bwrap` and a `systemd` scope with no network.
//!
//! ```
//! use prdm_export::{export, Cancel, Design, Format, Request};
//! use prdm_export::render::Renderer;
//!
//! let mut design = Design::new("Mi diseño");
//! design.files.insert("index.html".into(), "<p>Hola</p>".into());
//! let renderer = Renderer::unavailable();
//! let file = export(&renderer, &design, &Request::new(Format::Html), &Cancel::new())?;
//! assert_eq!(file.file_name, "mi-diseno.html");
//! # Ok::<(), prdm_export::Error>(())
//! ```

// Node compares extensions by their exact case, and these must answer alike.
#![allow(clippy::case_sensitive_file_extension_comparisons)]

mod archive;
mod deck;
pub mod dom;
mod export;
mod handoff;
mod markdown;
mod narrow;
mod page;
mod pdf;
mod pptx;
mod react;
pub mod render;
pub mod sanitize;
pub mod tokens;

pub use export::{export, file_name, Exported, Format, Request, Viewport};
pub use markdown::{markdown, MarkdownDesign, MarkdownDocument};
pub use narrow::{narrow, Narrow, Offender, NARROW_WIDTH};
pub use page::{at_end_of_body, preview, standalone};
pub use render::Cancel;
pub use sanitize::Files;
pub use tokens::DesignTokens;

/// A design as it is now. The caller reads it from the store; nothing here does.
#[derive(Debug, Clone, Default)]
pub struct Design {
    pub title: String,
    /// A deck goes without speaker notes, and is the only kind that becomes a PPTX.
    pub deck: bool,
    /// `path → content`.
    pub files: Files,
    /// `path → data: URL` of the images attached to it.
    pub images: Files,
    /// The CSS of the project's design system, put over the design's own tokens.
    pub tokens_css: Option<String>,
    /// The design system's tokens, for the delivery package.
    pub tokens: Option<DesignTokens>,
    pub revision: u32,
    /// The section of the document it illustrates.
    pub section: Option<String>,
}

impl Design {
    #[must_use]
    pub fn new(title: &str) -> Self {
        Self {
            title: title.to_owned(),
            revision: 1,
            ..Self::default()
        }
    }

    /// Its screens, by name.
    #[must_use]
    pub fn screens(&self) -> Vec<&str> {
        self.files
            .keys()
            .filter(|path| path.ends_with(".html"))
            .map(String::as_str)
            .collect()
    }

    /// `index.html`, or else the first screen by name.
    ///
    /// # Errors
    /// [`Error::NoScreen`].
    pub fn entry(&self) -> Result<&str, Error> {
        if self.files.contains_key("index.html") {
            Ok("index.html")
        } else {
            self.screens().first().copied().ok_or(Error::NoScreen)
        }
    }
}

/// Why there is no file. [`Error::code`] is the code Node's jobs record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    NoScreen,
    DesignTooComplex,
    ExportTooLarge,
    ExportTooSlow,
    UnsafeName,
    NoSlides,
    TooManySlides,
    NotADeck,
    Render(render::RenderError),
}

impl Error {
    #[must_use]
    pub fn code(self) -> &'static str {
        match self {
            Self::NoScreen => "no_screen",
            Self::DesignTooComplex => "design_too_complex",
            Self::ExportTooLarge => "export_too_large",
            Self::ExportTooSlow => "export_too_slow",
            Self::UnsafeName => "unsafe_name",
            Self::NoSlides => "no_slides",
            Self::TooManySlides => "too_many_slides",
            Self::NotADeck => "not_a_deck",
            Self::Render(error) => error.code(),
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "export: {}", self.code())
    }
}

impl std::error::Error for Error {}

impl From<render::RenderError> for Error {
    fn from(error: render::RenderError) -> Self {
        Self::Render(error)
    }
}

impl From<dom::TooComplex> for Error {
    fn from(_: dom::TooComplex) -> Self {
        Self::DesignTooComplex
    }
}
