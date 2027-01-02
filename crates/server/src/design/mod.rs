//! The design store (`packages/server/src/design/store.ts`): every change to a design's files goes
//! through here. It validates the path and the content, holds the limits of a design, refuses a write
//! made against a version that is no longer the current one, records a revision for each change, and
//! keeps no change that would touch a locked element. It shares the row lock of each design with
//! Node, so both can write at once.
//!
//! What a screen's HTML means is behind [`Screens`]; [`NativeScreens`] is that of `prdm-design-html`.

pub(crate) mod bind;
mod catalog_routes;
pub(crate) mod chat;
pub(crate) mod comments;
mod connector_routes;
pub(crate) mod content;
pub(crate) mod context_index;
mod edits;
mod env;
mod error;
mod guard;
mod history;
mod import_routes;
mod imports;
mod job_events;
mod job_routes;
mod job_written;
pub mod limits;
mod locks;
pub(crate) mod mcp;
mod native_screens;
mod pin_routes;
pub mod pins;
mod requests;
pub(crate) mod routes;
mod rows;
mod screens;
pub(crate) mod skills;
pub mod source;
mod store;
mod system_files;
pub(crate) mod system_library;
mod system_routes;
pub mod systems;
mod write;
pub(crate) use write::REVISION_EVENT;

/// What a confirmation says when the designs are no longer the ones it listed.
pub(crate) const DESIGNS_CHANGED: &str =
    "Los diseños cambiaron desde que se armó la tarjeta: pedilo de nuevo.";

pub use edits::EditedSlide;
pub(crate) use env::Env;
pub use error::{DesignError, DesignErrorCode, Touched};
pub use native_screens::NativeScreens;
pub use rows::{DesignFile, FileMeta, Lock};
pub use screens::Screens;
pub use store::{Author, DesignStore, NewDesign, Origin, Patch, Written};
