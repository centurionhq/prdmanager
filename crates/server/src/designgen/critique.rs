//! The review of a design that can already be delivered (SDD-142, PRD-046 R4.7): it is scored, what was
//! found is corrected, and the best version stays. Whatever fails, the design is not taken away.

use std::collections::{BTreeMap, HashSet};

use prdm_agent::{run_sub_turn, Llm, Message, SubTurn, SubTurnFinish};
use prdm_design_html::{contrast::check_contrast, lint::Finding};
use serde_json::{json, Value};
use tracing::Instrument;

use super::{
    data::{self, borrowed},
    job::{failure, internal, Critique, STEPS},
    model::NoTools,
    review,
    run::{Outcome, Run},
    screens::Stage,
};
use crate::jobs::JobError;

struct Scored {
    turn: prdm_agent::SubTurnResult,
    spent: u64,
    contrast: prdm_design_html::contrast::Report,
    /// Screens that could be drawn, and those the reviewer was shown.
    drawn: usize,
    shown: usize,
}

struct Verdicts<'a> {
    rounds: &'a [review::Round],
    /// What each scoring looked at: its revision and findings.
    versions: &'a [(i32, Vec<Finding>)],
    screens: usize,
    stopped_by: &'static str,
}

impl<L: Llm> Run<L> {
    /// Puts the design back as `target` had it, unless a person changed it since.
    async fn put_back(&self, target: i32, restored: &mut HashSet<i32>) -> bool {
        let Ok(revisions) = self.revisions().await else {
            return false;
        };
        let later: Vec<&data::Revision> = revisions.iter().filter(|r| r.number > target).collect();
        if later.is_empty()
            || later
                .iter()
                .any(|r| r.origin != "agent" && !restored.contains(&r.number))
        {
            return false;
        }
        let head = later.iter().map(|r| r.number).max();
        match self.restore_revision(target, head).await {
            Ok(revision) => {
                restored.insert(revision);
                true
            }
            Err(error) => {
                tracing::error!(code = ?error.code(), "a design could not be put back after its review");
                false
            }
        }
    }

    /// One scoring of the design as it is now, with its screens when the model takes images.
    async fn score(&self, max_tokens: u64) -> Result<Scored, JobError> {
        let all = self.files().await?;
        let sources: BTreeMap<String, String> = all
            .iter()
            .filter(|(path, _)| {
                [".html", ".css", ".svg"]
                    .iter()
                    .any(|end| path.ends_with(end))
            })
            .map(|(path, content)| (path.clone(), content.clone()))
            .collect();
        let files = borrowed(&sources);
        let contrast = check_contrast(&files);
        let mut shots = if self.llm.shared.options.vision {
            review::screenshots(&all, &self.tools.kind).await
        } else {
            Vec::new()
        };
        let drawn = shots.len();
        let mut spent = 0;
        let phases = self.llm.shared.options.phases;
        let section = self.document_section.clone().unwrap_or_default();
        loop {
            let shown = shots.len();
            let input = SubTurn {
                system: review::system(shown > 0),
                prompt: format!(
                    "{}\n\n{section}",
                    review::prompt(&files, &contrast, &self.rules, &self.about, &shots)
                ),
                images: shots.drain(..).map(|shot| shot.image).collect(),
                max_tokens: max_tokens.saturating_sub(spent),
                max_iterations: 1,
                max_completion_tokens: phases.max_output,
                reasoning_effort: Some(phases.critique),
                phase: Some("critique"),
            };
            let turn = run_sub_turn(&self.llm, &NoTools, input, &self.signal)
                .instrument(self.caller().span())
                .await
                .map_err(internal)?;
            spent += turn.charged_tokens;
            // A provider that refuses the pictures still reads the source.
            if turn.finish != SubTurnFinish::Error || shown == 0 {
                return Ok(Scored {
                    turn,
                    spent,
                    contrast,
                    drawn,
                    shown,
                });
            }
        }
    }

    /// Keeps the best version and says how the review went. The findings are those of the version put
    /// back, when one was.
    async fn close_review(
        &self,
        verdict: Verdicts<'_>,
        restored: &mut HashSet<i32>,
    ) -> Result<Option<Vec<Finding>>, JobError> {
        let Verdicts {
            rounds,
            versions,
            screens,
            stopped_by,
        } = verdict;
        // A correction that scored worse than an earlier version does not stay.
        let found: Vec<usize> = versions.iter().map(|(_, f)| f.len()).collect();
        let best = review::best_round(rounds, &found);
        let kept = best + 1 < rounds.len() && self.put_back(versions[best].0, restored).await;
        let marks: Vec<Value> = rounds.iter().map(review::Round::scores).collect();
        let mut event = json!({
            "type": "critique", "passed": stopped_by == "passed" && !kept,
            "stoppedBy": stopped_by, "rounds": rounds.len(), "screens": screens, "scores": marks,
        });
        if kept {
            event["kept"] = (best + 1).into();
        }
        self.emit(&event).await?;
        Ok(kept.then(|| versions[best].1.clone()))
    }

    #[allow(clippy::too_many_lines)] // one review, its rounds in order
    /// Scores a design that can already be delivered and has the designer fix what was found (R4.7).
    /// Whatever fails here, the design stays as it last could be delivered. A correction cut twice in a
    /// row still ends the job with that cause.
    pub(super) async fn critique(
        &mut self,
        config: Critique,
        delivered: Vec<Finding>,
    ) -> Result<Outcome, JobError> {
        let mut reviewer = 0;
        let mut revisions_spent = 0;
        let mut charged = 0;
        let mut scored = 0;
        let mut findings = delivered;
        let mut deliverable = self.revision().await?;
        // What each scoring looked at: the delivered design and then each correction.
        let mut versions = vec![(deliverable, findings.clone())];
        // The revisions the review itself put back: going back over one of them loses nobody's work.
        let mut restored = HashSet::new();
        let mut rounds: Vec<review::Round> = Vec::new();
        let mut screens = 0;
        self.llm
            .say(|progress| {
                progress.screen = None;
                progress.file = None;
                progress.at(3, "critique", "Revisando el diseño");
            })
            .await;
        self.phase = "critique";
        let stopped_by = loop {
            if rounds.len() >= config.max_rounds {
                break "max_rounds";
            }
            let Scored {
                turn,
                spent,
                contrast,
                drawn,
                shown,
            } = self
                .score(config.max_tokens.saturating_sub(charged))
                .await?;
            charged += spent;
            reviewer += spent;
            screens = shown;
            match turn.finish {
                SubTurnFinish::TokenBudgetExceeded => break "max_tokens",
                SubTurnFinish::Aborted => break "aborted",
                SubTurnFinish::Error => break "error",
                // The design stays as it was delivered.
                SubTurnFinish::TruncatedTwice => break "review_cut",
                _ => {}
            }
            let Some(verdict) = review::parse_verdict(&turn.text) else {
                break "unreadable";
            };
            let round = review::Round {
                verdict,
                contrast,
                drawn,
                screens,
            };
            let passed = round.passes();
            let told = round.render_for_model();
            rounds.push(round);
            if passed {
                break "passed";
            }
            if rounds.len() == config.max_rounds {
                break "max_rounds";
            }
            if charged >= config.max_tokens {
                break "max_tokens";
            }
            // The corrected design has to be scored again: what a scoring costs is kept for that.
            scored += 1;
            let budget = (config.max_tokens - charged)
                .checked_sub(reviewer / scored + self.margins.closing_overrun)
                .filter(|budget| *budget >= self.margins.min_revision);
            let Some(budget) = budget else {
                break "no_revision";
            };
            self.report(STEPS, "critique", "Corrigiendo lo observado")
                .await;
            self.messages.push(Message::user(told));
            self.phase = "patch";
            let outcome = self
                .generate(&Stage::Whole, false, deliverable, (budget, 0))
                .await?;
            revisions_spent += outcome.charged;
            charged += outcome.charged;
            if self.signal.aborted() {
                break "no_revision";
            }
            if let Some(failed) = &outcome.failure {
                self.put_back(deliverable, &mut restored).await;
                if failed.code == "output_cut_twice" {
                    break "output_cut_twice";
                }
                break "no_revision";
            }
            let revision = self.revision().await?;
            // Nothing was changed: scoring the same source again would only be paid for.
            if revision == deliverable {
                break "no_revision";
            }
            deliverable = revision;
            if !outcome.findings.is_empty() {
                findings = outcome.findings;
            }
            versions.push((revision, findings.clone()));
            self.report(STEPS, "critique", "Revisando el diseño").await;
        };
        if !self.signal.aborted() {
            let verdict = Verdicts {
                rounds: &rounds,
                versions: &versions,
                screens,
                stopped_by,
            };
            if let Some(best) = self.close_review(verdict, &mut restored).await? {
                findings = best;
            }
        }
        let cut = (stopped_by == "output_cut_twice").then(|| failure("output_cut_twice"));
        Ok(Outcome::new(reviewer + revisions_spent, cut, findings))
    }
}
