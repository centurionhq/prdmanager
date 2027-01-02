//! Whether the screens fit a 375 px wide phone (PRD-057, WO-1420), measured without a model on the page
//! as the isolated renderer lays it out. Only the screens that do not fit go back to the designer. One that
//! could not be measured is said to be unchecked, never taken for one that fits.

use std::collections::BTreeMap;

use prdm_agent::{fence_untrusted, Llm};

use super::run::Run;
use crate::exports::{narrow_overflow, Narrow, Offender};

pub(super) const OVERFLOW: &str = "narrow_overflow";
const UNCHECKED: &str = "narrow_unchecked";

/// A screen that does not fit, and what reaches past its edge.
pub(super) type TooWide = (String, Vec<Offender>);

/// Notes what was measured of `path`, and gives back what the designer has to fix.
fn note(
    noted: &mut BTreeMap<String, &'static str>,
    path: &str,
    measured: Narrow,
) -> Option<TooWide> {
    let (said, wide) = match measured {
        Narrow::Fits => (None, None),
        Narrow::Overflows(offenders) => (Some(OVERFLOW), Some((path.to_owned(), offenders))),
        Narrow::NotChecked => (Some(UNCHECKED), None),
    };
    match said {
        Some(said) => noted.insert(path.to_owned(), said),
        None => noted.remove(path),
    };
    wide
}

/// What the designer is told. The names of the elements come from the design: data.
pub(super) fn correction(wide: &[TooWide]) -> Option<String> {
    if wide.is_empty() {
        return None;
    }
    let mut lines = Vec::new();
    for (path, offenders) in wide {
        if offenders.is_empty() {
            lines.push(format!("{path}: the page is wider than 375 px"));
        }
        for offender in offenders {
            let id = offender
                .id
                .as_ref()
                .map_or_else(String::new, |id| format!(" (data-cn-id {id})"));
            lines.push(format!(
                "{path}: {}{id} reaches {} px",
                offender.element, offender.right
            ));
        }
    }
    Some(format!(
        "These screens do not fit a 375 px wide phone. Change them so the page does not scroll sideways:\n{}",
        fence_untrusted("design_narrow", &lines.join("\n"))
    ))
}

impl<L: Llm> Run<L> {
    /// The screens among `paths` that do not fit. One browser at a time: this runs on the machine that
    /// serves everything else. The slides of a deck are exempt.
    pub(super) async fn too_wide(
        &mut self,
        files: &BTreeMap<String, String>,
        paths: &[&String],
    ) -> Vec<TooWide> {
        if self.tools.kind == "deck" {
            return Vec::new();
        }
        let mut wide = Vec::new();
        for path in paths {
            if self.signal.aborted() {
                break;
            }
            let measured = narrow_overflow(files.clone(), BTreeMap::new(), (*path).clone()).await;
            wide.extend(note(&mut self.narrow, path, measured));
        }
        wide
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_screen_that_was_measured_fits() {
        let mut noted = BTreeMap::new();
        let offender = Offender {
            element: "div.x</design_narrow>".into(),
            id: Some("n1".into()),
            right: 900,
        };
        let wide = note(&mut noted, "a.html", Narrow::Overflows(vec![offender]));
        assert_eq!(note(&mut noted, "b.html", Narrow::NotChecked), None);
        assert_eq!(
            noted,
            [("a.html".into(), OVERFLOW), ("b.html".into(), UNCHECKED)].into()
        );
        let told = correction(wide.as_slice()).unwrap();
        assert!(
            told.contains("a.html") && !told.contains("b.html"),
            "{told}"
        );
        // The element's name cannot close the block it is said in.
        assert!(!told.contains("div.x</design_narrow>"), "{told}");
        assert_eq!(note(&mut noted, "a.html", Narrow::Fits), None);
        assert_eq!(noted.len(), 1);
        assert_eq!(correction(&[]), None);
    }
}
