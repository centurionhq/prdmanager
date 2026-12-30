//! The HTML of designs: the Rust side of `packages/server/src/design` (WO-1361).
//!
//! A screen is untrusted: it is read only through [`parse::parse_document`], which refuses the shapes of markup
//! that cost quadratic time, and it is shown only through [`sanitize::sanitize_html`]. Everything here gives what
//! the TypeScript gives, byte for byte; `tests/differential.rs` holds it to that. Offsets are bytes of the
//! source as it was written.
//!
//! ```
//! use std::collections::BTreeMap;
//! use prdm_design_html::{ids::assign_ids, sanitize::sanitize_html};
//!
//! let screen = "<p onclick=x>hola<script>alert(1)</script></p>";
//! let served = sanitize_html(screen, "index.html", &BTreeMap::new(), &BTreeMap::new());
//! assert_eq!(served, "<html><head></head><body><p>hola</p></body></html>");
//! assert!(assign_ids(screen, None).unwrap().html.contains("data-cn-id=\"cn-"));
//! ```

// Extensions and formatted pieces as the TypeScript compares and builds them.
#![allow(
    clippy::case_sensitive_file_extension_comparisons,
    clippy::format_collect,
    clippy::format_push_string
)]

pub mod anchors;
pub mod checks;
pub mod contrast;
pub mod deck;
pub mod dom;
pub mod element_css;
pub mod ids;
mod js;
pub mod lint;
pub mod locks;
pub mod parse;
pub mod patch;
pub mod paths;
pub mod sanitize;
pub mod serialize;
mod sink;
pub mod slides;
pub mod system;
pub mod tokens;
pub mod validate;
