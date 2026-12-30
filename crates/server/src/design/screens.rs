//! What the store needs to know of a screen's HTML. The store parses none of it: whoever builds a
//! [`super::DesignStore`] says how, so no screen is ever written without its ids and locks checked.

use std::collections::BTreeSet;

use super::error::Touched;

/// The rules of `element-ids.ts`, `lock-guard.ts` and `sanitize.ts`.
pub trait Screens: Send + Sync {
    /// `content` with a `data-cn-id` on every element to point at, keeping those of `previous`.
    /// `None` when the screen is nested or repeated too much to be shown.
    fn assign_ids(&self, content: &str, previous: Option<&str>) -> Option<String>;
    /// The ids of the elements a person can lock.
    fn element_ids(&self, content: &str) -> Vec<String>;
    /// Of `locked`, the elements that were there and that the write changed, hid or removed.
    fn changed(&self, before: Option<&str>, after: Option<&str>, locked: &[&str]) -> Vec<Touched>;
    /// Of `locked`, the elements that `written` holds more copies of.
    fn repeated(&self, before: Option<&str>, written: &str, locked: &[&str]) -> Vec<Touched>;
    /// The `assets/` images the screen at `path` would embed.
    fn embedded_images(&self, content: &str, path: &str) -> BTreeSet<String>;
}
