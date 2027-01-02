//! One screen at a time (SDD-191, ADR-019 E4). The code, not the model, splits the request: after the
//! plan each screen is made from a fresh context (rules, skill, contract, what goes on it and the request),
//! checked, saved and marked before the next one. It is still one job, and one that resumes skips what is
//! done.

use std::collections::BTreeSet;

use prdm_agent::{fence_untrusted, Llm, Message};
use serde_json::{json, Value};

use super::{
    frame::Frame,
    job::{failure, with_contract, PINNED, RESUMED_NOTE},
    plan::Screen,
    run::{Outcome, Run},
};
use crate::jobs::JobError;

pub(super) const SCREEN_DONE_EVENT: &str = "screen_done";

/// What a pass is asked to leave right.
#[derive(Debug, Clone)]
pub(super) enum Stage {
    /// The design as a whole.
    Whole,
    /// One screen of the plan.
    Screen(Screen),
}

impl<L: Llm> Run<L> {
    pub(super) fn planned_screens(&self) -> &[Screen] {
        self.plan
            .as_ref()
            .map_or(&[], |plan| plan.contract.screens.as_slice())
    }

    /// What the screens are framed with: the contract, and the screens there are or will be.
    pub(super) async fn set_frame(&self) -> Result<(), JobError> {
        let mut screens: BTreeSet<String> = self.files().await?.into_keys().collect();
        screens.extend(
            self.planned_screens()
                .iter()
                .map(|screen| screen.path.clone()),
        );
        self.tools.memory().frame = Frame {
            contract: self.contract.clone(),
            screens,
        };
        Ok(())
    }

    /// Starts the conversation of one part of the job over, with what an earlier attempt stored of it.
    pub(super) fn open_segment(&mut self, segment: Option<usize>, ask: String) {
        self.segment = segment;
        self.messages.truncate(PINNED - 1);
        self.messages.push(Message::user(ask));
        let stored = self.stored.remove(&segment).unwrap_or_default();
        self.saved
            .store(stored.len(), std::sync::atomic::Ordering::Relaxed);
        if !stored.is_empty() {
            self.messages
                .extend(prdm_agent::history::seal_replayed_history(stored));
            self.messages.push(Message::user(RESUMED_NOTE));
        }
    }

    /// The skill the plan chose, loaded for a screen without a call of the model.
    fn loaded_skill(&self) -> Option<String> {
        let id = self.plan.as_ref()?.skill.as_deref()?;
        let loaded = self.tools.load_skill(&json!({ "skill": id })).ok()?;
        Some(format!(
            "The skill {id} is already loaded, do not load it again:\n{loaded}"
        ))
    }

    fn screen_ask(&self, at: usize, screen: &Screen) -> String {
        let of = self.planned_screens().len();
        let what = json!({ "path": screen.path, "title": screen.title, "content": screen.content });
        let mut ask = format!(
            "{}\n\nMake one screen of this design now, number {} of {of}. Write only its file: the other screens are made on their own, so link to them by their path and do not write them.\n{}",
            with_contract(&self.ask, &self.contract),
            at + 1,
            fence_untrusted("design_screen", &what.to_string())
        );
        if screen.menu == Some(false) {
            ask.push_str("\nThis screen has no menu: write no menu marker.");
        }
        for part in [self.loaded_skill(), self.document_section.clone()]
            .into_iter()
            .flatten()
        {
            ask = format!("{ask}\n\n{part}");
        }
        ask
    }

    /// What is asked once every screen is written: only what the checks or the reviewer find.
    fn whole_ask(&self) -> String {
        let screens: Vec<Value> = self
            .planned_screens()
            .iter()
            .map(|screen| json!({ "path": screen.path, "title": screen.title }))
            .collect();
        format!(
            "{}\n\nThe planned screens were made one by one. Read what you need with read_design_file and fix what is said below.\n{}",
            with_contract(&self.ask, &self.contract),
            fence_untrusted("design_plan", &Value::from(screens).to_string())
        )
    }

    /// Makes the screens that are not done yet, then checks the design as a whole. `charged` is what
    /// planning them cost.
    pub(super) async fn write_screens(
        &mut self,
        base: i32,
        mut charged: u64,
    ) -> Result<Outcome, JobError> {
        let screens = self.planned_screens().to_vec();
        let of = screens.len();
        let fit = self.fit_screens().await?;
        self.llm.say(|progress| progress.screens = Some(of)).await;
        for (at, screen) in screens.into_iter().enumerate().take(fit) {
            if self.done.contains(&at) {
                continue;
            }
            let (left, spare) = self.writable(charged, false);
            let left = left.min(self.margins.unit);
            if left < self.margins.headroom {
                let failed = Some(failure("job_budget_exceeded"));
                return Ok(Outcome::new(charged, failed, Vec::new()));
            }
            let ask = self.screen_ask(at, &screen);
            self.open_segment(Some(at), ask);
            let label = format!("Escribiendo {}", screen.path);
            self.llm
                .say(|progress| {
                    progress.screen = Some(at + 1);
                    progress.file = Some(screen.path.clone());
                    progress.at(2, "screen", &label);
                })
                .await;
            let path = screen.path.clone();
            let made = self
                .generate(&Stage::Screen(screen), false, base, (left, spare))
                .await?;
            charged += made.charged;
            // What a screen could not get right is judged with the whole design.
            let fatal = made
                .failure
                .filter(|failed| failed.code != "validation_failed");
            if fatal.is_some() || self.signal.aborted() {
                return Ok(Outcome::new(charged, fatal, Vec::new()));
            }
            if !self.wrote(&path, base).await? {
                let failed = Some(failure("no_changes"));
                return Ok(Outcome::new(charged, failed, Vec::new()));
            }
            self.emit(&json!({ "type": SCREEN_DONE_EVENT, "screen": at + 1, "screens": of, "path": path }))
                .await?;
            self.done.insert(at);
        }
        if fit < of {
            let failed = Some(failure("screens_left_out"));
            return Ok(Outcome::new(charged, failed, Vec::new()));
        }
        // The screens written before this job get the entries it added to the menu.
        let files = self.files().await?;
        let mut added = self.contract.menu.clone();
        added.retain(|item| {
            self.plan
                .as_ref()
                .is_some_and(|plan| plan.added.contains(&item.path))
        });
        self.tools
            .sync_menus(self.tools.design, &files, &added)
            .await
            .map_err(super::job::internal)?;
        let ask = self.whole_ask();
        self.open_segment(Some(of), ask);
        self.llm
            .say(|progress| {
                progress.screen = None;
                progress.file = None;
                progress.at(3, "checking", "Revisando");
            })
            .await;
        let checked = self.check(&Stage::Whole, false, base).await?;
        if checked.is_clean() {
            return Ok(Outcome::new(charged, None, Vec::new()));
        }
        self.messages.push(Message::user(checked.correction()));
        self.report(3, "screen", "Corrigiendo lo observado").await;
        let mut made = self
            .generate(&Stage::Whole, false, base, self.writable(charged, false))
            .await?;
        made.charged += charged;
        Ok(made)
    }
}
