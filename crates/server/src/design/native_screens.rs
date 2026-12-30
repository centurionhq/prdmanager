//! The [`Screens`] of real HTML: `element-ids.ts`, `lock-guard.ts` and `sanitize.ts`, by way of
//! `prdm-design-html`.

use std::collections::BTreeSet;

use prdm_design_html::{ids, locks, sanitize::embedded_references};

use super::{Screens, Touched};

/// The rules the gateway writes screens with.
///
/// ```
/// use prdm_server::design::{NativeScreens, Screens};
///
/// let written = NativeScreens.assign_ids("<p>a</p>", None).unwrap();
/// let ids = NativeScreens.element_ids(&written);
/// let changed = written.replace(">a<", ">b<");
/// let locked = [ids[0].as_str()];
/// let touched = NativeScreens.changed(Some(&written), Some(&changed), &locked);
/// assert_eq!(touched[0].tag, "p");
/// ```
#[derive(Debug, Clone, Copy, Default)]
pub struct NativeScreens;

fn touched(elements: Vec<locks::Element>) -> Vec<Touched> {
    elements
        .into_iter()
        .map(|element| Touched::new(&element.id, &element.tag))
        .collect()
}

impl Screens for NativeScreens {
    fn assign_ids(&self, content: &str, previous: Option<&str>) -> Option<String> {
        ids::assign_ids(content, previous)
            .ok()
            .map(|assigned| assigned.html)
    }

    fn element_ids(&self, content: &str) -> Vec<String> {
        ids::index_elements(content)
            .map(|(_, elements)| elements.into_iter().filter_map(|e| e.id).collect())
            .unwrap_or_default()
    }

    fn changed(&self, before: Option<&str>, after: Option<&str>, locked: &[&str]) -> Vec<Touched> {
        touched(locks::changed(before, after, locked))
    }

    fn repeated(&self, before: Option<&str>, written: &str, locked: &[&str]) -> Vec<Touched> {
        touched(locks::repeated(before, written, locked))
    }

    fn embedded_images(&self, content: &str, path: &str) -> BTreeSet<String> {
        embedded_references(content, path)
            .into_iter()
            .filter(|reference| reference.starts_with("assets/"))
            .collect()
    }
}
