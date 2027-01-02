//! A change to a design (SDD-191, ADR-019 E6): no plan and no review. The screens it is about and the
//! contract go with the request, no skill has to be loaded, and only what the job touches is checked.

use std::collections::{BTreeMap, BTreeSet};

use prdm_agent::{fence_untrusted, Llm};

use super::{
    data,
    frame::renamed_entry,
    job::{internal, with_contract},
    plan::Screen,
    renames::after_change,
    run::Run,
};
use crate::jobs::JobError;

/// More than this of the screens is left for the designer to read.
const INCLUDED_MAX_CHARS: usize = 16_000;

const CHANGE_NOTE: &str = "This is a change to what is already there. Do not load a skill (rule 2 does not apply) unless a whole new screen is asked for. Patch only what the request asks with patch_design_file; do not rewrite or restyle anything else, and read only what you need.";

/// The screens a change is about: those its comments are on and those the request names by file or
/// title, or the only one there is.
#[allow(clippy::case_sensitive_file_extension_comparisons)] // as the store tells a screen
fn affected<'a>(
    files: &'a BTreeMap<String, String>,
    request: &str,
    commented: &BTreeSet<String>,
    planned: &[Screen],
) -> Vec<&'a str> {
    let request = request.to_lowercase();
    let screens: Vec<&str> = files
        .keys()
        .map(String::as_str)
        .filter(|path| path.ends_with(".html"))
        .collect();
    if screens.len() == 1 {
        return screens;
    }
    let named = |path: &str| {
        let title = planned
            .iter()
            .find(|screen| screen.path == path)
            .map(|screen| screen.title.to_lowercase())
            .filter(|title| !title.is_empty());
        request.contains(&path.to_lowercase())
            || title.is_some_and(|title| request.contains(&title))
    };
    screens
        .into_iter()
        .filter(|path| commented.contains(*path) || named(path))
        .collect()
}

impl<L: Llm> Run<L> {
    /// The request of a change, with the files there are and the screens it is about.
    pub(super) async fn change_ask(&self) -> Result<String, JobError> {
        let files = self.files().await?;
        let mut ask = format!(
            "{}\n\n{CHANGE_NOTE}\n\nThe files of the design:\n{}",
            with_contract(&self.ask, &self.contract),
            fence_untrusted(
                "design_files",
                &files.keys().cloned().collect::<Vec<_>>().join("\n")
            )
        );
        if let Some(section) = &self.document_section {
            ask = format!("{ask}\n\n{section}");
        }
        let about = affected(
            &files,
            &self.tools.request,
            &self.commented,
            &self.contract.screens,
        );
        let size: usize = about.iter().map(|path| files[*path].chars().count()).sum();
        if !about.is_empty() && size <= INCLUDED_MAX_CHARS {
            for path in about {
                ask = format!(
                    "{ask}\n\n{path} as it is now; do not read it again:\n{}",
                    fence_untrusted("design_screen", &files[path])
                );
            }
        }
        Ok(ask)
    }

    /// Keeps what a delivered change renamed: in the contract, and in the menu of the other screens.
    pub(super) async fn keep_renames(&mut self, base: i32) -> Result<(), JobError> {
        let Some((paths, before)) = self.touched(base).await? else {
            return Ok(());
        };
        let files = self.files().await?;
        let next = after_change(&self.contract, &self.ask, &before, &files, &paths);
        if next == self.contract {
            return Ok(());
        }
        let renames: Vec<(String, Option<String>)> = self
            .contract
            .menu
            .iter()
            .filter_map(|old| {
                let new = next.menu.iter().find(|item| item.path == old.path);
                let label = new.map(|item| item.label.clone());
                (label.as_ref() != Some(&old.label)).then(|| (old.label.clone(), label))
            })
            .collect();
        self.contract = next;
        self.save_contract().await?;
        self.tools
            .patch_menus(self.tools.design, &files, |_, block| {
                renames.iter().fold(block.to_owned(), |block, (old, new)| {
                    renamed_entry(&block, old, new.as_deref())
                })
            })
            .await
            .map_err(internal)
    }

    /// Whether this job, over all its attempts, changed `path`.
    pub(super) async fn wrote(&self, path: &str, base: i32) -> Result<bool, JobError> {
        let touched = self.touched(base).await?;
        Ok(touched.is_some_and(|(paths, _)| paths.contains(path)))
    }

    /// What this job changed, and the files as they were before it: since its first write, or `base` if it
    /// has written nothing. `None` when there is nothing to compare with.
    pub(super) async fn touched(
        &self,
        base: i32,
    ) -> Result<Option<(BTreeSet<String>, BTreeMap<String, String>)>, JobError> {
        let revisions = self.revisions().await?;
        let since = revisions
            .iter()
            .filter(|r| r.origin == "agent" && r.in_job)
            .map(|r| r.number - 1)
            .min()
            .unwrap_or(base);
        // A new design has no revision before its first: there were no files.
        let before = match revisions.iter().find(|r| r.number == since) {
            Some(before) => data::files_of(self.pool(), self.org(), self.tools.design, before)
                .await
                .map_err(internal)?,
            None if since == 0 => BTreeMap::new(),
            None => return Ok(None),
        };
        let paths = self
            .files()
            .await?
            .into_iter()
            .filter(|(path, content)| before.get(path) != Some(content))
            .map(|(path, _)| path)
            .collect();
        Ok(Some((paths, before)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_is_about_the_screens_it_names() {
        let files: BTreeMap<String, String> = ["index.html", "members.html", "a.css"]
            .map(|path| (path.to_owned(), String::new()))
            .into();
        let planned = [Screen {
            path: "members.html".into(),
            title: "Miembros".into(),
            ..Screen::default()
        }];
        let about = |request: &str| affected(&files, request, &BTreeSet::new(), &planned);
        assert_eq!(about("Arreglá la tabla de miembros"), ["members.html"]);
        assert_eq!(about("En index.html, otro color"), ["index.html"]);
        assert!(about("Otro color").is_empty());
    }
}
