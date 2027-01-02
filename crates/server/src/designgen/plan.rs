//! The plan of a new design and the contract its screens share (SDD-191, ADR-019 E4 and E5). One call at
//! high effort says which screens are made and what they have in common; the contract is kept with the
//! design, so a later job reads it and only adds to it.

use std::sync::{Mutex, PoisonError};

use prdm_agent::{
    fence_untrusted, run_agent_loop, CallOptions, Event, FinishReason, Limits, LoopInput, Message,
    Meter, ToolError, ToolSpec, Tools,
};
use prdm_design_html::paths::is_design_path;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{
    frame::{HEADER_MARKER, MENU_MARKER},
    job::{failure, PassOptions, PINNED},
    run::Run,
    tools::{self, JobTools},
};
use crate::{agent::schema, jobs::JobError};

pub(super) const PLAN_TOOL: &str = "save_design_plan";
pub(super) const PLAN_EVENT: &str = "plan";
const MAX_CONTRACT_SCREENS: usize = 60;
const MAX_MENU_ITEMS: usize = 20;
const MAX_STATES: usize = 30;
const MAX_ASSUMPTIONS: usize = 40;
const PLAN_ITERATIONS: u32 = 4;
/// Under the column's 262144 bytes, which Postgres counts with its own spaces.
const MAX_STORED_BYTES: usize = 200_000;

const PLAN_NOTE: &str = "Plan this design before anything is written: call save_design_plan once and write no files. Do not load a skill now; say which one fits in \"skill\".
- screens: only the screens this request asks to make or remake, one entry each: path (ending in .html; a new design starts at index.html), title, content (everything that goes on it, from the brief and the document) and menu (false for a screen without the menu, such as a sign in).
- menu and header: only when the request asks for navigation or a header the screens share; otherwise leave them out. The server draws the menu as <nav class=\"cn-menu\"> with one link for each entry and puts the header inside <header class=\"cn-header\">, where {{title}} stands for each screen's title: style both in css.
- states: the names of the states the screens show, one name for each state.
- css: a short stylesheet for what the screens share, using the design system's tokens.
- assumptions: what you supposed because neither the brief nor the document says it. Invent no option, field, language or rule: when a screen would need one, leave it out and list it here.";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Screen {
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub content: String,
    /// Whether it carries the menu; it does unless the plan says not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub menu: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct MenuItem {
    pub label: String,
    pub path: String,
}

/// What the screens of one design share.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct Contract {
    pub screens: Vec<Screen>,
    pub menu: Vec<MenuItem>,
    pub header: String,
    pub states: Vec<String>,
    pub css: String,
    pub assumptions: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(super) struct Plan {
    #[serde(default)]
    pub skill: Option<String>,
    /// The paths of the menu entries this plan added to the contract.
    #[serde(default)]
    pub added: Vec<String>,
    #[serde(flatten)]
    pub contract: Contract,
}

fn add<T: Clone>(kept: &mut Vec<T>, more: &[T], max: usize, same: impl Fn(&T, &T) -> bool) {
    for item in more {
        if kept.len() < max && !kept.iter().any(|old| same(old, item)) {
            kept.push(item.clone());
        }
    }
}

impl Contract {
    /// Adds what is missing; what was already agreed stays as it was.
    pub(super) fn extend(&mut self, more: &Self) {
        add(
            &mut self.screens,
            &more.screens,
            MAX_CONTRACT_SCREENS,
            |a, b| a.path == b.path,
        );
        add(&mut self.menu, &more.menu, MAX_MENU_ITEMS, |a, b| {
            a.path == b.path || a.label == b.label
        });
        add(&mut self.states, &more.states, MAX_STATES, |a, b| {
            a.to_lowercase() == b.to_lowercase()
        });
        add(
            &mut self.assumptions,
            &more.assumptions,
            MAX_ASSUMPTIONS,
            |a, b| a == b,
        );
        if self.header.is_empty() {
            self.header.clone_from(&more.header);
        }
        if self.css.is_empty() {
            self.css.clone_from(&more.css);
        }
    }

    /// The contract as it is kept with the design: without what goes on each screen, which only the job's
    /// plan needs, and small enough for its column.
    pub(super) fn stored(&self) -> Self {
        let mut kept = self.clone();
        for screen in &mut kept.screens {
            screen.content.clear();
        }
        let too_big = |contract: &Self| {
            serde_json::to_string(contract).is_ok_and(|json| json.len() > MAX_STORED_BYTES)
        };
        if too_big(&kept) {
            kept.assumptions.clear();
        }
        if too_big(&kept) {
            kept.css.clear();
        }
        if too_big(&kept) {
            kept.header.clear();
        }
        while too_big(&kept) && (kept.screens.pop().is_some() || kept.states.pop().is_some()) {}
        kept
    }

    /// The contract as the designer reads it: data, since it came out of a request and a document.
    pub(super) fn for_model(&self) -> Option<String> {
        if *self == Self::default() {
            return None;
        }
        let screens: Vec<Value> = self
            .screens
            .iter()
            .map(|screen| json!({ "path": screen.path, "title": screen.title }))
            .collect();
        let shared = json!({
            "screens": screens, "menu": self.menu, "header": self.header,
            "states": self.states, "css": self.css, "assumptions": self.assumptions,
        });
        let mut told = vec![
            "The shared contract of this design. Every screen keeps to it: the same names, states and look."
                .to_owned(),
        ];
        if !self.menu.is_empty() {
            told.push(format!("Where the menu goes write {MENU_MARKER}, never a menu of your own: the server puts it there."));
        }
        if !self.header.is_empty() {
            told.push(format!(
                "Where the header goes write {HEADER_MARKER}: the server puts it there."
            ));
        }
        if !self.css.is_empty() {
            told.push("The server adds the contract's css to the head of each screen: use it, do not write it again.".to_owned());
        }
        if !self.states.is_empty() {
            told.push("Put each state label alone in an element with class=\"cn-state\", with exactly a name of the contract.".to_owned());
        }
        Some(format!(
            "{}\n{}",
            told.join("\n"),
            fence_untrusted("design_contract", &shared.to_string())
        ))
    }
}

#[allow(clippy::case_sensitive_file_extension_comparisons)] // as the store and the lints tell a screen
fn screen_path(path: &str) -> bool {
    is_design_path(path) && path.ends_with(".html")
}

/// The plan as the model sent it, or what is wrong with it.
fn read_plan(arguments: Value) -> Result<Plan, ToolError> {
    let mut plan: Plan = serde_json::from_value(arguments)
        .map_err(|_| ToolError::new("invalid_arguments", "that is not a plan"))?;
    let mut screens = Vec::new();
    add(
        &mut screens,
        &plan.contract.screens,
        MAX_CONTRACT_SCREENS,
        |a: &Screen, b: &Screen| a.path == b.path,
    );
    let paths = screens
        .iter()
        .map(|s| &s.path)
        .chain(plan.contract.menu.iter().map(|item| &item.path));
    if let Some(bad) = paths.into_iter().find(|path| !screen_path(path)) {
        return Err(ToolError::new(
            "invalid_path",
            format!("{bad} is not a screen of a design: use a relative path ending in .html"),
        ));
    }
    plan.contract.screens = screens;
    plan.contract.css = unescaped(plan.contract.css);
    plan.contract.header = unescaped(plan.contract.header);
    Ok(plan)
}

/// A model at times escapes a long string twice: it arrives as one line with `\n` written out, which in
/// CSS breaks every rule after the first. Text with real line breaks is left as it came.
fn unescaped(text: String) -> String {
    if text.contains('\n') || !text.contains("\\n") {
        return text;
    }
    text.replace("\\r", "")
        .replace("\\n", "\n")
        .replace("\\t", "\t")
        .replace("\\\"", "\"")
}

/// The tools of the planning call: the document and the plan itself.
struct PlanTools<'a> {
    job: &'a JobTools,
    specs: Vec<ToolSpec>,
    saved: Mutex<Option<Plan>>,
}

impl Tools for PlanTools<'_> {
    fn specs(&self) -> &[ToolSpec] {
        &self.specs
    }

    async fn run(&self, name: &str, arguments: Value) -> Result<Value, ToolError> {
        if name != PLAN_TOOL {
            return self.job.run(name, arguments).await;
        }
        let Some(spec) = self.specs.iter().find(|s| s.definition.name == PLAN_TOOL) else {
            return Err(ToolError::new("unknown_tool", "no such tool"));
        };
        schema::validate(&spec.definition.parameters, &arguments)
            .map_err(|message| ToolError::new("invalid_arguments", message))?;
        let plan = read_plan(arguments)?;
        *self.saved.lock().unwrap_or_else(PoisonError::into_inner) = Some(plan);
        Ok(json!({ "saved": true }))
    }
}

impl<L: prdm_agent::Llm> Run<L> {
    /// The request with what the design already has, as the planning call reads it.
    async fn plan_messages(&self) -> Result<Vec<Message>, JobError> {
        let files: Vec<String> = self.files().await?.into_keys().collect();
        let mut ask = format!("{}\n\n{PLAN_NOTE}", self.ask);
        if let Some(section) = &self.document_section {
            ask = format!("{ask}\n\n{section}");
        }
        if !files.is_empty() {
            ask = format!(
                "{ask}\n\nThe design already has these files:\n{}",
                fence_untrusted("design_files", &files.join("\n"))
            );
        }
        if let Some(contract) = self.contract.for_model() {
            ask = format!("{ask}\n\n{contract}\nIt is kept as it is: add only what is missing.");
        }
        let mut messages = self.messages[..PINNED - 1].to_vec();
        messages.push(Message::user(ask));
        Ok(messages)
    }

    /// One pass that can only plan. `None` when the model answered without a plan.
    async fn plan_pass(
        &self,
        max_tokens: u64,
    ) -> Result<(u64, Option<Plan>, FinishReason, bool), JobError> {
        let phases = self.llm.shared.options.phases;
        let mut specs = tools::plan_specs();
        specs.retain(|spec| {
            spec.definition.name != "read_document" || self.tools.document.is_some()
        });
        let planner = PlanTools {
            job: &self.tools,
            specs,
            saved: Mutex::default(),
        };
        let input = LoopInput {
            llm: &self.llm,
            tools: &planner,
            hooks: &PassOptions(CallOptions {
                phase: Some("plan"),
                reasoning_effort: Some(phases.plan),
                max_tokens: Some(phases.max_output),
                ..CallOptions::default()
            }),
            checkpoint: &(),
            caller: self.caller(),
            messages: self.plan_messages().await?,
            model: Some(self.llm.shared.options.model.clone()),
            limits: Limits {
                max_iterations: PLAN_ITERATIONS,
                max_tokens_per_turn: max_tokens,
                max_completion_tokens: phases.max_output,
                max_continuations: 1,
                closing_answer: false,
                final_answer_headroom: self.margins.headroom,
                pinned_messages: PINNED,
                ..Limits::default()
            },
            reasoning_effort: Some(phases.plan),
            signal: self.loop_signal.clone(),
            side: Meter::default(),
        };
        let mut failed = false;
        let result = run_agent_loop(input, &mut |event| {
            failed |= matches!(event, Event::Error { .. });
        })
        .await;
        let plan = planner
            .saved
            .into_inner()
            .unwrap_or_else(PoisonError::into_inner);
        Ok((result.charged_tokens, plan, result.finish_reason, failed))
    }

    /// Plans the job, once more if the model failed, and keeps the plan and the contract. Without a plan
    /// the job goes on as one piece. Returns what it cost.
    pub(super) async fn make_plan(
        &mut self,
        budget: u64,
    ) -> Result<(u64, Option<JobError>), JobError> {
        self.phase = "plan";
        self.report(1, "planning", "Planificando las pantallas")
            .await;
        let mut charged = 0;
        for attempt in 0..2 {
            self.attempt = attempt;
            let (spent, plan, finish, failed) =
                self.plan_pass(budget.saturating_sub(charged)).await?;
            charged += spent;
            if let Some(plan) = plan.filter(|plan| !plan.contract.screens.is_empty()) {
                self.keep_plan(plan).await?;
                return Ok((charged, None));
            }
            if finish == FinishReason::TruncatedTwice {
                return Ok((charged, Some(failure("output_cut_twice"))));
            }
            if !failed || self.signal.aborted() {
                return Ok((charged, None));
            }
            tokio::select! {
                () = tokio::time::sleep(self.llm.shared.options.retry_delay) => {}
                () = self.signal.fired() => return Ok((charged, None)),
            }
        }
        Ok((charged, Some(JobError::new("llm_error", true))))
    }

    async fn keep_plan(&mut self, mut plan: Plan) -> Result<(), JobError> {
        let had: Vec<String> = self.contract.menu.iter().map(|i| i.path.clone()).collect();
        self.contract.extend(&plan.contract);
        plan.added = self.contract.menu.iter().map(|i| i.path.clone()).collect();
        plan.added.retain(|path| !had.contains(path));
        self.save_contract().await?;
        let mut event = serde_json::to_value(&plan).unwrap_or_default();
        event["type"] = PLAN_EVENT.into();
        self.emit(&event).await?;
        self.plan = Some(plan);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(path: &str, title: &str) -> Screen {
        Screen {
            path: path.into(),
            title: title.into(),
            ..Screen::default()
        }
    }

    #[test]
    fn a_doubly_escaped_style_is_read_as_lines() {
        let css = r#":root {\n\t--a: 1;\n}\nbody { font-family: \"Inter\"; }"#;
        let plan = read_plan(json!({ "screens": [], "css": css })).unwrap();
        assert_eq!(
            plan.contract.css,
            ":root {\n\t--a: 1;\n}\nbody { font-family: \"Inter\"; }"
        );
        // Text that has its line breaks keeps what it wrote, escapes included.
        let kept = "a::after { content: \"\\n\" }\n.b {}";
        assert_eq!(unescaped(kept.into()), kept);
    }

    #[test]
    fn a_later_job_only_adds_to_the_contract() {
        let mut kept = Contract {
            screens: vec![screen("index.html", "Tokens")],
            states: vec!["Vence pronto".into()],
            header: "Acme".into(),
            ..Contract::default()
        };
        kept.extend(&Contract {
            screens: vec![screen("index.html", "Otra"), screen("b.html", "B")],
            states: vec!["vence pronto".into(), "Vencido".into()],
            header: "Otra marca".into(),
            css: ".a{}".into(),
            ..Contract::default()
        });
        assert_eq!(kept.screens.len(), 2);
        assert_eq!(kept.screens[0].title, "Tokens");
        assert_eq!(kept.states, ["Vence pronto", "Vencido"]);
        assert_eq!((kept.header.as_str(), kept.css.as_str()), ("Acme", ".a{}"));
        assert!(Contract::default().for_model().is_none());
    }

    #[test]
    fn what_is_stored_fits_the_column_without_the_screens_content() {
        let mut contract = Contract {
            screens: (0..60).map(|n| screen(&format!("{n}.html"), "A")).collect(),
            css: ".a{}".into(),
            ..Contract::default()
        };
        for screen in &mut contract.screens {
            screen.content = "x".repeat(10_000);
        }
        let stored = contract.stored();
        assert!(stored.screens.iter().all(|s| s.content.is_empty()));
        assert_eq!((stored.screens.len(), stored.css.as_str()), (60, ".a{}"));
        contract.css = "é".repeat(200_000);
        let stored = contract.stored();
        assert!(serde_json::to_string(&stored).unwrap().len() <= MAX_STORED_BYTES);
        assert_eq!(stored.screens.len(), 60);
    }

    #[test]
    fn a_plan_names_screens_of_the_design() {
        let plan = read_plan(json!({ "screens": [{ "path": "index.html", "title": "A" }] }));
        assert_eq!(plan.unwrap().contract.screens.len(), 1);
        let outside = read_plan(json!({ "screens": [{ "path": "../x.html", "title": "A" }] }));
        assert_eq!(outside.unwrap_err().code, "invalid_path");
    }
}
