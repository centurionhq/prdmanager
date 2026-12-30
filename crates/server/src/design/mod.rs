//! The design store (`packages/server/src/design/store.ts`): every change to a design's files goes
//! through here. It validates the path and the content, holds the limits of a design, refuses a write
//! made against a version that is no longer the current one, records a revision for each change, and
//! keeps no change that would touch a locked element. It shares the row lock of each design with
//! Node, so both can write at once.
//!
//! What a screen's HTML means is not here: see [`Screens`].

mod error;
mod guard;
mod history;
pub mod limits;
mod locks;
mod rows;
mod screens;
pub mod source;
mod store;
pub mod systems;
mod write;

pub use error::{DesignError, DesignErrorCode, Touched};
pub use rows::{DesignFile, FileMeta, Lock};
pub use screens::Screens;
pub use store::{Author, DesignStore, NewDesign, Origin, Patch, Written};
