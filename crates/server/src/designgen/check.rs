//! The checks that need no model, and what is said of them to the designer.

use std::collections::BTreeMap;

use prdm_agent::{fence_untrusted, Llm};
use prdm_design_html::{
    lint::{lint_design, render_findings_for_model, Finding, Severity},
    validate::{validate_design, Issue},
};

use super::{
    data::borrowed,
    frame::label_problems,
    narrow::{self, TooWide},
    plan::Screen,
    renames::after_change,
    run::Run,
    screens::Stage,
    tables,
};
use crate::jobs::JobError;

/// Stands for a planned screen that is not written yet.
const STAND_IN: &str = "<!doctype html><html><head></head><body></body></html>";

pub(super) struct Checked {
    /// The screens that do not fit a 375 px wide phone.
    wide: Vec<TooWide>,
    /// State names and menu entries that are not those of the contract.
    labels: Vec<String>,
    /// Rows and cells that a style takes out of their table.
    tables: Vec<String>,
    pub(super) issues: Vec<Issue>,
    pub(super) findings: Vec<Finding>,
    pub(super) unchanged: bool,
}

impl Checked {
    pub(super) fn is_clean(&self) -> bool {
        self.issues.is_empty()
            && self.findings.is_empty()
            && self.labels.is_empty()
            && self.wide.is_empty()
            && self.tables.is_empty()
            && !self.unchanged
    }

    pub(super) fn correction(&self) -> String {
        let mut parts = Vec::new();
        if self.unchanged {
            parts.push(
                "Nothing was written. Make the change asked for with patch_design_file.".to_owned(),
            );
        }
        if !self.issues.is_empty() {
            let lines: Vec<String> = self
                .issues
                .iter()
                .map(|i| format!("{} in {}: {}", i.code, i.path, i.message))
                .collect();
            parts.push(format!(
                "The design cannot be delivered yet. Fix each of these:\n{}",
                fence_untrusted("design_check", &lines.join("\n"))
            ));
        }
        if !self.labels.is_empty() {
            parts.push(format!(
                "Use the names of the contract, unless the request asks to rename them. Fix each of these:\n{}",
                fence_untrusted("design_labels", &self.labels.join("\n"))
            ));
        }
        if !self.tables.is_empty() {
            parts.push(format!(
                "These tables are broken: their columns do not line up. Fix each of these:\n{}",
                fence_untrusted("design_tables", &self.tables.join("\n"))
            ));
        }
        parts.extend(narrow::correction(&self.wide));
        parts.push(render_findings_for_model(&self.findings));
        parts.retain(|part| !part.is_empty());
        parts.join("\n\n")
    }
}

impl<L: Llm> Run<L> {
    pub(super) fn p0(&self, files: &BTreeMap<String, String>) -> Vec<Finding> {
        let mut findings = lint_design(&borrowed(files), &self.colors);
        findings.retain(|finding| finding.severity == Severity::P0);
        findings
    }

    fn deck(&self) -> bool {
        self.tools.kind == "deck"
    }

    /// The checks that need no model, over what the stage answers for.
    #[allow(clippy::case_sensitive_file_extension_comparisons)] // as the store tells a screen
    pub(super) async fn check(
        &mut self,
        stage: &Stage,
        change: bool,
        since: i32,
    ) -> Result<Checked, JobError> {
        let files = self.files().await?;
        let mut issues = match stage {
            Stage::Whole => self.issues(&files, self.planned_screens()),
            Stage::Screen(screen) => {
                // The screens still to come are stood in for: a link to one is not broken.
                let mut all = files.clone();
                for other in self.planned_screens() {
                    if other.path != screen.path {
                        all.entry(other.path.clone())
                            .or_insert_with(|| STAND_IN.to_owned());
                    }
                }
                let mut found = self.issues(&all, std::slice::from_ref(screen));
                found.retain(|issue| issue.path == screen.path);
                found
            }
        };
        issues.dedup_by(|a, b| a.path == b.path && a.code == b.code && a.message == b.message);
        let mut findings = self.p0(&files);
        // A change answers for what it touched, and for what it broke elsewhere.
        let touched = if change {
            self.touched(since).await?
        } else {
            None
        };
        if let Some((paths, before)) = &touched {
            let old = self.issues(before, &[]);
            issues.retain(|issue| paths.contains(&issue.path) || !old.contains(issue));
            findings.retain(|finding| paths.contains(&finding.path));
        }
        if let Stage::Screen(screen) = stage {
            findings.retain(|finding| finding.path == screen.path);
        }
        // Only the names this job changed are its to answer for: a person's edit is never put back.
        let done = self.touched(since).await?;
        let contract = match &done {
            Some((paths, before)) if change => {
                after_change(&self.contract, &self.ask, before, &files, paths)
            }
            _ => self.contract.clone(),
        };
        let labels = files
            .iter()
            .filter(|(path, _)| path.ends_with(".html"))
            .filter(|(path, _)| match stage {
                Stage::Whole => true,
                Stage::Screen(screen) => **path == screen.path,
            })
            .filter(|(path, _)| {
                touched
                    .as_ref()
                    .is_none_or(|(paths, _)| paths.contains(*path))
            })
            .flat_map(|(path, content)| {
                let old = done.as_ref().and_then(|(_, before)| before.get(path));
                let had = old.map_or_else(Vec::new, |old| label_problems(path, old, &contract));
                let mut problems = label_problems(path, content, &contract);
                problems.retain(|problem| !had.contains(problem));
                problems
            })
            .collect();
        // A screen that was there before is not made just by being there.
        let unwritten = match stage {
            Stage::Screen(screen) => {
                files.contains_key(&screen.path) && !self.wrote(&screen.path, since).await?
            }
            Stage::Whole => false,
        };
        // Only the screens the stage answers for, and of a change those it wrote.
        let measured: Vec<&String> = files
            .keys()
            .filter(|path| path.ends_with(".html"))
            .filter(|path| match stage {
                Stage::Whole => true,
                Stage::Screen(screen) => **path == screen.path,
            })
            .filter(|path| {
                touched
                    .as_ref()
                    .is_none_or(|(paths, _)| paths.contains(*path))
            })
            .collect();
        let tables = measured
            .iter()
            .flat_map(|path| tables::problems(path, &files[path.as_str()]))
            .collect();
        let wide = self.too_wide(&files, &measured).await;
        Ok(Checked {
            tables,
            wide,
            labels,
            issues,
            findings,
            unchanged: unwritten || (change && self.revision().await? == since),
        })
    }

    /// What keeps the files from being delivered, planned screens that are missing among them.
    pub(super) fn issues(
        &self,
        files: &BTreeMap<String, String>,
        planned: &[Screen],
    ) -> Vec<Issue> {
        let mut issues = validate_design(&borrowed(files), self.deck());
        for screen in planned {
            if !files.contains_key(&screen.path) {
                issues.push(Issue {
                    path: screen.path.clone(),
                    code: "missing_screen",
                    message: "the planned screen was not written".to_owned(),
                });
            }
        }
        issues
    }
}
