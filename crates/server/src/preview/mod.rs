//! The preview origin (ADR-013): a second listener that only serves designs. It has no session, never
//! reads or sets a cookie, only answers `GET`, and every answer carries the policy that sandboxes what
//! it serves. Each request checks the signed link again, and that the person it was made for can still
//! see the project. Node serves the same links (`preview/listener.ts`).

mod listener;
pub mod page;
mod samples;
pub mod token;

pub(crate) use listener::listener;

/// `/d/<token>/<path in the design>`.
pub const PATH_PREFIX: &str = "/d/";
