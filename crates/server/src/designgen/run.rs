use std::{
    collections::{BTreeMap, HashSet},
    sync::atomic::{AtomicUsize, Ordering},
};

use prdm_agent::{
    fence_untrusted,
    history::{seal_replayed_history, ResendStep},
    run_agent_loop, run_sub_turn, CallOptions, Checkpoint, Event, FinishReason, Limits, Llm,
    LoopInput, Message, Meter, Signal, SubTurn, SubTurnFinish, WrapUp,
};
use prdm_design_html::{
    contrast::check_contrast,
    lint::{lint_design, render_findings_for_model, Finding, Severity},
    validate::{validate_design, Issue},
};
use serde_json::{json, Value};
use sqlx::PgPool;
use tokio::sync::{mpsc, watch};

use super::{
    data::{self, borrowed},
    job::{
        failure, internal, Critique, PassOptions, Request, CHECKPOINT, CLOSING_OVERRUN,
        FINAL_ANSWER_HEADROOM, MAX_CONTINUATIONS, MAX_CORRECTIONS, MAX_ITERATIONS, MIN_REVISION,
        PINNED, REPLAYED, RESUMED_NOTE, STEPS, WRAP_UP_BELOW, WRAP_UP_NOTE,
    },
    model::{resendable, NoTools, Progress, Recorded, Store},
    review,
    tools::JobTools,
};
use crate::{
    design::{Author, DesignError, Origin},
    jobs::{self, Job, JobError, Queue},
};

pub(super) struct Run<L> {
    pub(super) llm: Recorded<L>,
    pub(super) tools: JobTools,
    pub(super) messages: Vec<Message>,
    pub(super) colors: Vec<String>,
    /// What was asked and what it is judged against, for the reviewer.
    pub(super) about: String,
    pub(super) rules: String,
    pub(super) queue: Queue,
    pub(super) job: Job,
    /// How many messages after the pinned ones are stored.
    pub(super) saved: AtomicUsize,
    pub(super) progress: Progress,
    /// The step the job is in, said with each call and in the log.
    pub(super) phase: &'static str,
    /// How many corrections the current pass is: 0 for the first.
    pub(super) attempt: u32,
    /// Why the runner told the job to stop.
    pub(super) cause: watch::Receiver<Option<jobs::Abort>>,
    /// Fired when the job has to stop.
    pub(super) signal: Signal,
    /// And also when the designer keeps writing over what is locked.
    pub(super) loop_signal: Signal,
}

pub(super) struct Outcome {
    pub(super) charged: u64,
    pub(super) failure: Option<JobError>,
    /// Quality findings of what can be delivered.
    pub(super) findings: Vec<Finding>,
}

impl Outcome {
    fn new(charged: u64, failure: Option<JobError>, findings: Vec<Finding>) -> Self {
        Self {
            charged,
            failure,
            findings,
        }
    }
}

/// How one pass over the design ended.
struct Turn {
    charged: u64,
    /// The model failed.
    failed: bool,
    finish: FinishReason,
}

/// The cause of a pass that stopped short of its own end.
fn stopped_short(finish: FinishReason) -> Option<&'static str> {
    match finish {
        FinishReason::TruncatedTwice => Some("output_cut_twice"),
        FinishReason::Truncated => Some("output_cut"),
        FinishReason::MaxIterations => Some("max_iterations"),
        _ => None,
    }
}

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

struct Checked {
    issues: Vec<Issue>,
    findings: Vec<Finding>,
    unchanged: bool,
}

impl Checked {
    fn correction(&self) -> String {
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
        parts.push(render_findings_for_model(&self.findings));
        parts.retain(|part| !part.is_empty());
        parts.join("\n\n")
    }
}

impl<L: Llm> Run<L> {
    pub(super) fn pool(&self) -> &PgPool {
        &self.tools.pool
    }

    pub(super) fn org(&self) -> &str {
        &self.tools.org
    }

    fn cause(&self) -> Option<jobs::Abort> {
        *self.cause.borrow()
    }

    pub(super) async fn emit(&self, data: &Value) -> Result<(), JobError> {
        self.queue
            .append_event(self.job.id, data)
            .await
            .map(drop)
            .map_err(internal)
    }

    async fn report(&mut self, step: u32, label: &str) {
        self.progress
            .report(&self.queue, self.job.id, step, label)
            .await;
    }

    pub(super) async fn files(&self) -> Result<BTreeMap<String, String>, JobError> {
        data::files(self.pool(), self.org(), self.tools.design)
            .await
            .map_err(internal)
    }

    async fn revision(&self) -> Result<i32, JobError> {
        data::current_revision(self.pool(), self.org(), self.tools.design)
            .await
            .map_err(internal)
    }

    async fn revisions(&self) -> Result<Vec<data::Revision>, JobError> {
        data::revisions(self.pool(), self.org(), self.tools.design, self.job.id)
            .await
            .map_err(internal)
    }

    fn p0(&self, files: &BTreeMap<String, String>) -> Vec<Finding> {
        let mut findings = lint_design(&borrowed(files), &self.colors);
        findings.retain(|finding| finding.severity == Severity::P0);
        findings
    }

    fn deck(&self) -> bool {
        self.tools.kind == "deck"
    }

    /// Puts back what an earlier attempt of this job had done, so it goes on instead of starting over.
    pub(super) async fn restore(&mut self) -> Result<(), JobError> {
        let mut stored: Vec<Message> = Vec::new();
        let mut seq = 0;
        loop {
            let events = self
                .queue
                .events_after(self.job.id, seq, 500)
                .await
                .map_err(internal)?;
            let Some((last, _)) = events.last() else {
                break;
            };
            seq = *last;
            for (_, data) in &events {
                if data["type"] == CHECKPOINT {
                    let messages: Vec<Message> =
                        serde_json::from_value(data["messages"].clone()).map_err(internal)?;
                    stored.extend(messages);
                }
            }
        }
        if stored.is_empty() {
            return Ok(());
        }
        for call in stored.iter().flat_map(|message| &message.tool_calls) {
            if REPLAYED.contains(&call.name.as_str()) {
                prdm_agent::dispatch(&self.tools, &call.name, &call.arguments_json).await;
            }
        }
        self.saved.store(stored.len(), Ordering::Relaxed);
        self.messages.extend(seal_replayed_history(stored));
        self.messages.push(Message::user(RESUMED_NOTE));
        Ok(())
    }

    /// One pass of the model over the design, until it stops calling tools or the model fails.
    async fn pass(&mut self, max_tokens: u64) -> (Turn, Vec<Message>) {
        let phases = self.llm.shared.options.phases;
        let effort = phases.write;
        let hooks = PassOptions(CallOptions {
            phase: Some(self.phase),
            reasoning_effort: Some(effort),
            max_tokens: Some(phases.max_output),
        });
        let base: Vec<Message> = self.messages[PINNED..].to_vec();
        let store = Store {
            queue: &self.queue,
            job: self.job.id,
            saved: &self.saved,
            base: &base,
        };
        let input = LoopInput {
            llm: &self.llm,
            tools: &self.tools,
            hooks: &hooks,
            checkpoint: &store,
            messages: self.messages.clone(),
            model: Some(self.llm.shared.options.model.clone()),
            limits: Limits {
                max_iterations: MAX_ITERATIONS,
                max_tokens_per_turn: max_tokens,
                max_completion_tokens: phases.max_output,
                max_continuations: MAX_CONTINUATIONS,
                // The rules, the turn context and the brief: nothing else says what is being made.
                pinned_messages: PINNED,
                resend_step: Some(ResendStep {
                    tokens: 25_000,
                    messages: 16,
                }),
                wrap_up: Some(WrapUp {
                    below: WRAP_UP_BELOW,
                    content: WRAP_UP_NOTE.to_owned(),
                }),
                ..Limits::default()
            },
            reasoning_effort: Some(effort),
            signal: self.loop_signal.clone(),
            side: Meter::default(),
        };
        let (send, mut receive) = mpsc::unbounded_channel();
        let looping = async move {
            run_agent_loop(input, &mut move |event| {
                // The reader lives as long as the loop does.
                let _ = send.send(event);
            })
            .await
        };
        let (queue, job, progress) = (&self.queue, self.job.id, &mut self.progress);
        let reading = async move {
            let mut failed = false;
            while let Some(event) = receive.recv().await {
                match event {
                    Event::Error { .. } => failed = true,
                    Event::ToolCall { tool_call } => {
                        let (step, label) = progress.of(&tool_call.name, &tool_call.arguments_json);
                        progress.report(queue, job, step, &label).await;
                    }
                    // A call can think for minutes before it asks for anything.
                    Event::Reasoning { .. } => {
                        progress
                            .report(queue, job, 1, "Pensando el próximo cambio")
                            .await;
                    }
                    _ => {}
                }
            }
            failed
        };
        let (result, failed) = tokio::join!(looping, reading);
        let turn = Turn {
            charged: result.charged_tokens,
            failed,
            finish: result.finish_reason,
        };
        (turn, result.new_messages)
    }

    /// A pass, and once more if the model failed: what it had confirmed stays in the conversation.
    async fn designer_turn(&mut self, max_tokens: u64) -> Turn {
        let mut charged = 0;
        let mut attempt = 0;
        loop {
            let (mut turn, new_messages) = self.pass(max_tokens.saturating_sub(charged)).await;
            charged += turn.charged;
            turn.charged = charged;
            self.messages.extend(resendable(&new_messages));
            Store {
                queue: &self.queue,
                job: self.job.id,
                saved: &self.saved,
                base: &self.messages[PINNED..],
            }
            .save(&[])
            .await;
            let over = attempt > 0
                || self.loop_signal.aborted()
                || self.llm.refused.load(Ordering::Relaxed)
                // The answers were cut twice in a row: asking again would only be paid for.
                || turn.finish == FinishReason::TruncatedTwice;
            if !turn.failed || over {
                return turn;
            }
            attempt += 1;
            tokio::select! {
                () = tokio::time::sleep(self.llm.shared.options.retry_delay) => {}
                () = self.signal.fired() => return Turn { failed: true, ..turn },
            }
        }
    }

    async fn check(&mut self, change: bool, since: i32) -> Result<Checked, JobError> {
        let files = self.files().await?;
        Ok(Checked {
            issues: validate_design(&borrowed(&files), self.deck()),
            findings: self.p0(&files),
            unchanged: change && self.revision().await? == since,
        })
    }

    /// Writes, checks and corrects within `budget`.
    async fn generate(
        &mut self,
        change: bool,
        base: i32,
        budget: u64,
    ) -> Result<Outcome, JobError> {
        let mut spent = 0;
        let mut correction = 0;
        loop {
            self.attempt = correction;
            let Turn {
                charged,
                failed,
                finish,
            } = self.designer_turn(budget.saturating_sub(spent)).await;
            spent += charged;
            let done = |failure, findings| Ok(Outcome::new(spent, failure, findings));
            // The runner settles a cancelled or stopped job by itself.
            if self.signal.aborted() {
                return done(None, Vec::new());
            }
            if finish == FinishReason::TruncatedTwice {
                return done(Some(failure("output_cut_twice")), Vec::new());
            }
            // A pass the lock refusals cut short is judged by what it left.
            if failed && !self.loop_signal.aborted() {
                return done(Some(JobError::new("llm_error", true)), Vec::new());
            }
            self.report(3, "Revisando").await;
            let checked = self.check(change, base).await?;
            if checked.issues.is_empty() && checked.findings.is_empty() && !checked.unchanged {
                return done(None, Vec::new());
            }
            // Nothing was written because what was asked is locked: asking again changes nothing.
            if checked.unchanged && !self.tools.memory().refused.is_empty() {
                return done(Some(failure("element_locked")), Vec::new());
            }
            // A pass that hit a limit is not asked to correct: what it left is judged as it is.
            if let Some(cause) = stopped_short(finish) {
                if !checked.issues.is_empty() || checked.unchanged {
                    return done(Some(failure(cause)), Vec::new());
                }
                return done(None, checked.findings);
            }
            let out = budget.saturating_sub(spent) < FINAL_ANSWER_HEADROOM;
            if correction >= MAX_CORRECTIONS || out || self.loop_signal.aborted() {
                if !checked.issues.is_empty() {
                    let code = if out {
                        "job_budget_exceeded"
                    } else {
                        "validation_failed"
                    };
                    return done(Some(failure(code)), Vec::new());
                }
                if checked.unchanged {
                    return done(Some(failure("no_changes")), Vec::new());
                }
                // Quality findings are said, never a reason to withhold a design that can be shown.
                return done(None, checked.findings);
            }
            correction += 1;
            self.messages.push(Message::user(checked.correction()));
        }
    }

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

    async fn restore_revision(&self, number: i32, head: Option<i32>) -> Result<i32, DesignError> {
        self.tools
            .store
            .restore_revision(self.tools.design, number, &self.job.requested_by, head)
            .await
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
        loop {
            let shown = shots.len();
            let input = SubTurn {
                system: review::system(shown > 0),
                prompt: review::prompt(&files, &contrast, &self.rules, &self.about, &shots),
                images: shots.drain(..).map(|shot| shot.image).collect(),
                max_tokens: max_tokens.saturating_sub(spent),
                max_iterations: 1,
                max_completion_tokens: phases.max_output,
                reasoning_effort: Some(phases.critique),
                phase: Some("critique"),
            };
            let turn = run_sub_turn(&self.llm, &NoTools, input, &self.signal)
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
    /// Whatever fails here, the design stays as it last could be delivered.
    async fn critique(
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
        self.report(3, "Revisando el diseño").await;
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
                SubTurnFinish::TruncatedTwice => break "output_cut_twice",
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
                .checked_sub(reviewer / scored + CLOSING_OVERRUN)
                .filter(|budget| *budget >= MIN_REVISION);
            let Some(budget) = budget else {
                break "no_revision";
            };
            self.emit(&json!({ "type": "progress", "step": STEPS, "total": STEPS, "label": "Corrigiendo lo observado" }))
                .await?;
            self.messages.push(Message::user(told));
            self.phase = "patch";
            let outcome = self.generate(false, deliverable, budget).await?;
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
            self.emit(&json!({ "type": "progress", "step": STEPS, "total": STEPS, "label": "Revisando el diseño" }))
                .await?;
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
        Ok(Outcome::new(reviewer + revisions_spent, None, findings))
    }

    /// What a job that did not succeed leaves behind. With `deliver`, the latest complete revision it
    /// wrote is put back and delivered. Otherwise a screen left half written goes back to what it was. A
    /// person's change made meanwhile is never gone over.
    async fn salvage(&self, deliver: bool) -> Result<bool, DesignError> {
        let (pool, org, design) = (self.pool(), self.org(), self.tools.design);
        let revisions = data::revisions(pool, org, design, self.job.id).await?;
        let written: Vec<&data::Revision> = revisions
            .iter()
            .filter(|r| r.origin == "agent" && r.in_job)
            .collect();
        let Some(first) = written.last().map(|r| r.number) else {
            return Ok(false);
        };
        if revisions
            .iter()
            .any(|r| r.number > first && r.origin != "agent")
        {
            return Ok(false);
        }
        let latest = revisions.first().map(|r| r.number);
        if deliver {
            for revision in written {
                let files = data::files_of(pool, org, design, revision).await?;
                if !validate_design(&borrowed(&files), self.deck()).is_empty() {
                    continue;
                }
                if Some(revision.number) != latest {
                    self.restore_revision(revision.number, latest).await?;
                }
                return Ok(true);
            }
        }
        let current = data::files(pool, org, design).await?;
        let unfinished = validate_design(&borrowed(&current), false)
            .iter()
            .any(|i| i.code == "no_screen" || i.code == "incomplete_document");
        if !unfinished {
            return Ok(false);
        }
        if revisions.iter().any(|r| r.number == first - 1) {
            self.restore_revision(first - 1, latest).await?;
        } else {
            let author = Author::new(
                &self.job.requested_by,
                Origin::Agent,
                "unfinished screen taken back",
            );
            for path in current.keys() {
                self.tools
                    .store
                    .delete_file(design, path, None, &author)
                    .await?;
            }
        }
        Ok(false)
    }

    /// Whether a complete version was delivered; a salvage that is refused leaves the job as it ended.
    async fn try_salvage(&self, deliver: bool) -> bool {
        self.salvage(deliver).await.unwrap_or_else(|error| {
            tracing::error!(code = ?error.code(), "a design could not be put back after its job failed");
            false
        })
    }

    /// What happens to a generation that ran out of budget, broke or was cancelled.
    async fn settle(&mut self, made: Outcome) -> Result<Outcome, JobError> {
        if self.signal.aborted() {
            // A stopped or lost job runs again and builds on what is there; a cancelled one is over.
            if self.cause() == Some(jobs::Abort::Cancelled) {
                self.try_salvage(false).await;
            }
            return Ok(made);
        }
        let Some(failed) = &made.failure else {
            return Ok(made);
        };
        if failed.retryable && self.job.attempt < self.job.max_attempts {
            return Ok(made);
        }
        let deliver = failed.code == "job_budget_exceeded" || failed.code == "llm_error";
        if !self.try_salvage(deliver).await {
            return Ok(made);
        }
        self.report(STEPS, "Entregando la última versión completa")
            .await;
        let findings = self.p0(&self.files().await?);
        Ok(Outcome::new(made.charged, None, findings))
    }

    /// The generation and then its review, within `budget`.
    pub(super) async fn produce(&mut self, asked: &Request, base: i32, budget: u64) -> Outcome {
        let made = async {
            let made = self.generate(asked.change, base, budget).await?;
            let made = self.settle(made).await?;
            if made.failure.is_some() || self.signal.aborted() {
                return Ok(made);
            }
            let (mut charged, mut findings) = (made.charged, made.findings);
            if let Some(config) = self.llm.shared.options.critique {
                let config = Critique {
                    max_tokens: config.max_tokens.min(budget.saturating_sub(charged)),
                    ..config
                };
                // Whatever fails here, the design stays delivered.
                if let Ok(reviewed) = self.critique(config, findings.clone()).await {
                    charged += reviewed.charged;
                    findings = reviewed.findings;
                } else {
                    tracing::error!("the design could not be reviewed");
                }
                // Cancelled while it was being corrected.
                if self.cause() == Some(jobs::Abort::Cancelled) {
                    self.try_salvage(false).await;
                }
            }
            if !findings.is_empty() && !self.signal.aborted() {
                let named: Vec<Value> = findings
                    .iter()
                    .map(|f| json!({ "id": f.id, "path": f.path }))
                    .collect();
                self.emit(&json!({ "type": "warnings", "findings": named }))
                    .await?;
            }
            Ok::<_, JobError>(Outcome::new(charged, None, Vec::new()))
        }
        .await;
        // What was spent is not known: the whole reservation stands.
        made.unwrap_or_else(|error| Outcome::new(budget, Some(error), Vec::new()))
    }
}
