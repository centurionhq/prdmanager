use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicUsize, Ordering},
};

use prdm_agent::{
    fence_untrusted,
    history::{seal_replayed_history, ResendStep},
    run_agent_loop, CallOptions, Caller, Checkpoint, Event, FinishReason, Limits, Llm, LoopInput,
    Message, Meter, Signal, WrapUp,
};
use prdm_design_html::{
    lint::{lint_design, render_findings_for_model, Finding, Severity},
    validate::{validate_design, Issue},
};
use serde_json::{json, Value};
use sqlx::PgPool;
use tokio::sync::{mpsc, watch};

use super::{
    data::{self, borrowed},
    job::{
        failure, internal, with_contract, Critique, PassOptions, Request, CHECKPOINT,
        FINAL_ANSWER_HEADROOM, MAX_CONTINUATIONS, MAX_CORRECTIONS, MAX_ITERATIONS, PINNED,
        REPLAYED, RESUMED_NOTE, STEPS, WRAP_UP_BELOW, WRAP_UP_NOTE,
    },
    model::{resendable, Progress, Recorded, Store},
    plan::{Contract, Plan, PLAN_EVENT},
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
    /// The request, without the contract or the plan.
    pub(super) ask: String,
    /// What the screens share, as saved with the design.
    pub(super) contract: Contract,
    pub(super) plan: Option<Plan>,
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
    pub(super) fn new(charged: u64, failure: Option<JobError>, findings: Vec<Finding>) -> Self {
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

    pub(super) fn cause(&self) -> Option<jobs::Abort> {
        *self.cause.borrow()
    }

    pub(super) async fn emit(&self, data: &Value) -> Result<(), JobError> {
        self.queue
            .append_event(self.job.id, data)
            .await
            .map(drop)
            .map_err(internal)
    }

    pub(super) async fn report(&mut self, step: u32, label: &str) {
        self.progress
            .report(&self.queue, self.job.id, step, label)
            .await;
    }

    pub(super) async fn save_contract(&self) -> Result<(), JobError> {
        let contract = serde_json::to_value(&self.contract).map_err(internal)?;
        data::save_contract(self.pool(), self.org(), self.tools.design, &contract)
            .await
            .map_err(internal)
    }

    pub(super) async fn files(&self) -> Result<BTreeMap<String, String>, JobError> {
        data::files(self.pool(), self.org(), self.tools.design)
            .await
            .map_err(internal)
    }

    pub(super) async fn revision(&self) -> Result<i32, JobError> {
        data::current_revision(self.pool(), self.org(), self.tools.design)
            .await
            .map_err(internal)
    }

    pub(super) async fn revisions(&self) -> Result<Vec<data::Revision>, JobError> {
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
                if data["type"] == PLAN_EVENT {
                    self.plan = serde_json::from_value(data.clone()).ok();
                }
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

    pub(super) fn caller(&self) -> Caller {
        Caller {
            agent: "designer",
            id: self.job.id.to_string(),
        }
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
            caller: self.caller(),
            messages: self.messages.clone(),
            model: Some(self.llm.shared.options.model.clone()),
            limits: Limits {
                max_iterations: MAX_ITERATIONS,
                max_tokens_per_turn: max_tokens,
                max_completion_tokens: phases.max_output,
                max_continuations: MAX_CONTINUATIONS,
                // Nobody reads the last words of a design job.
                closing_answer: false,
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
    pub(super) async fn generate(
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

    pub(super) async fn restore_revision(
        &self,
        number: i32,
        head: Option<i32>,
    ) -> Result<i32, DesignError> {
        self.tools
            .store
            .restore_revision(self.tools.design, number, &self.job.requested_by, head)
            .await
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
    pub(super) async fn try_salvage(&self, deliver: bool) -> bool {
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

    /// Plans a new design before it is written. A change has no plan, and a job that an earlier attempt
    /// or version started writing goes on as it was.
    async fn planned(&mut self, change: bool, budget: u64) -> Result<Option<Outcome>, JobError> {
        let started = self.messages.len() > PINNED;
        if change || (self.plan.is_none() && started) {
            return Ok(None);
        }
        let mut charged = 0;
        if self.plan.is_none() {
            let (spent, failure) = self.make_plan(budget).await?;
            charged = spent;
            if failure.is_some() || self.signal.aborted() {
                return Ok(Some(Outcome::new(charged, failure, Vec::new())));
            }
        }
        if let Some(plan) = &self.plan {
            let screens = serde_json::to_string(&plan.contract.screens).map_err(internal)?;
            let ask = format!(
                "{}\n\nThe planned screens. Make each of them:\n{}",
                with_contract(&self.ask, &self.contract),
                fence_untrusted("design_plan", &screens)
            );
            self.messages[PINNED - 1] = Message::user(ask);
        }
        self.phase = "write";
        Ok(Some(Outcome::new(charged, None, Vec::new())))
    }

    /// The generation and then its review, within `budget`.
    pub(super) async fn produce(&mut self, asked: &Request, base: i32, budget: u64) -> Outcome {
        let made = async {
            let planning = self.planned(asked.change, budget).await?;
            let planned = planning.as_ref().map_or(0, |p| p.charged);
            if let Some(ended) = planning.filter(|p| p.failure.is_some() || self.signal.aborted()) {
                return Ok(ended);
            }
            let mut made = self
                .generate(asked.change, base, budget.saturating_sub(planned))
                .await?;
            made.charged += planned;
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
                    // The design stays as it was delivered, and the job says why it stopped.
                    if reviewed.failure.is_some() {
                        return Ok(Outcome::new(charged, reviewed.failure, Vec::new()));
                    }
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
