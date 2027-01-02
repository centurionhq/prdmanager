//! Design generation (SDD-141, SDD-142): the jobs of the `design` lane, over the loop of `prdm-agent`.
//! Off unless `PRDM_RUST_JOB_LANES` names `design`; the Node server reads it too and leaves the lane alone.

mod budget;
mod change;
mod check;
pub mod content;
mod critique;
mod data;
mod frame;
mod job;
mod model;
mod narrow;
mod plan;
pub mod prompt;
mod renames;
mod replace;
mod review;
mod run;
mod screens;
mod section;
mod tables;
mod tools;
pub(crate) use tools::code;

use std::{sync::Arc, time::Duration};

pub use job::{handler, Critique, Options, Phases};
use prdm_agent::{deepseek, ReasoningEffort};

use crate::{
    jobs::{rust_lanes, Lane, LaneOwner, Runner, RunnerOptions, RUST_LANES_VAR},
    quotas::Limits,
    state::AppState,
};

const RETRY_DELAY: Duration = Duration::from_secs(5);

/// What the lane reads from the environment, with the names of Node. It holds the provider's key.
pub(crate) struct Settings {
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
    quotas: Limits,
    screen_budget: u64,
    change_budget: u64,
    concurrency: i32,
    critique: Option<Critique>,
    phases: Phases,
}

impl Settings {
    /// `None` unless the lane is this server's and there is a model.
    ///
    /// # Errors
    /// Names the variable that does not hold, never its value.
    pub(crate) fn from_vars(
        var: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Arc<Self>>, String> {
        let var = |name: &str| var(name).filter(|value| !value.is_empty());
        if !rust_lanes(var(RUST_LANES_VAR).as_deref())?.contains(&Lane::Design) {
            return Ok(None);
        }
        // As in Node: without a model nothing is run, and the jobs wait.
        let Some(api_key) = var("DEEPSEEK_API_KEY") else {
            return Ok(None);
        };
        let positive = |name: &str, default: i64| {
            var(name)
                .map_or(Ok(default), |value| value.parse::<i64>())
                .ok()
                .filter(|value| *value > 0)
                .ok_or_else(|| format!("{name} must be a positive integer"))
        };
        let one_of = |name: &str, allowed: &[&str], default: &str| {
            let value = var(name).unwrap_or_else(|| default.to_owned());
            if allowed.contains(&value.as_str()) {
                Ok(value)
            } else {
                Err(format!("{name} must be one of {}", allowed.join(", ")))
            }
        };
        let defaults = Limits::default();
        let quotas = Limits {
            daily_design_per_org: positive(
                "PRDM_AGENT_DAILY_DESIGN_TOKENS_PER_ORG",
                defaults.daily_design_per_org,
            )?,
            daily_global: positive("PRDM_AGENT_DAILY_TOKENS_GLOBAL", defaults.daily_global)?,
            ..defaults
        };
        let rounds = one_of("PRDM_DESIGN_CRITIQUE_ROUNDS", &["1", "2", "3"], "2")?;
        let tokens = positive("PRDM_DESIGN_CRITIQUE_TOKENS", 200_000)?;
        let critique =
            (one_of("PRDM_DESIGN_CRITIQUE", &["on", "off"], "on")? == "on").then(|| Critique {
                max_rounds: rounds.parse().unwrap_or(2),
                max_tokens: u64::try_from(tokens).unwrap_or_default(),
            });
        let effort = |name: &str, default: ReasoningEffort| {
            Ok::<_, String>(
                match one_of(name, &["default", "none", "low", "high", "max"], "default")?.as_str()
                {
                    "none" => ReasoningEffort::None,
                    "low" => ReasoningEffort::Low,
                    "high" => ReasoningEffort::High,
                    "max" => ReasoningEffort::Max,
                    _ => default,
                },
            )
        };
        let standard = Phases::default();
        let max_output = positive(
            "PRDM_DESIGN_MAX_OUTPUT_TOKENS",
            i64::try_from(standard.max_output).unwrap_or(i64::MAX),
        )?;
        let phases = Phases {
            plan: effort("PRDM_DESIGN_EFFORT_PLAN", standard.plan)?,
            write: effort("PRDM_DESIGN_EFFORT_WRITE", standard.write)?,
            critique: effort("PRDM_DESIGN_EFFORT_CRITIQUE", standard.critique)?,
            max_output: u64::try_from(max_output).unwrap_or(standard.max_output),
        };
        Ok(Some(Arc::new(Self {
            api_key,
            base_url: var("DEEPSEEK_BASE_URL"),
            model: var("DEEPSEEK_MODEL"),
            quotas,
            screen_budget: positive("PRDM_DESIGN_SCREEN_TOKENS", 400_000)?.unsigned_abs(),
            change_budget: positive("PRDM_DESIGN_CHANGE_TOKENS", 150_000)?.unsigned_abs(),
            concurrency: i32::try_from(positive("PRDM_DESIGN_JOB_CONCURRENCY", 1)?)
                .map_err(|_| "PRDM_DESIGN_JOB_CONCURRENCY must be a positive integer")?,
            critique,
            phases,
        })))
    }
}

/// Runs the lane beside the requests. What cannot be started is logged and left out.
pub(crate) async fn start(api: &crate::state::Settings) {
    let Some(settings) = api.design_lane.clone() else {
        return;
    };
    let mut config = deepseek::Config::new(settings.api_key.clone());
    if let Some(url) = &settings.base_url {
        config.base_url.clone_from(url);
    }
    if let Some(model) = &settings.model {
        config.model.clone_from(model);
    }
    let llm = match deepseek::DeepSeek::new(config) {
        Ok(llm) => llm,
        Err(error) => {
            tracing::error!(%error, "the design lane is not run");
            return;
        }
    };
    let options = Options {
        model: llm.model().to_owned(),
        vision: llm.takes_images(),
        quotas: settings.quotas,
        screen_budget: settings.screen_budget,
        change_budget: settings.change_budget,
        critique: settings.critique,
        phases: settings.phases,
        retry_delay: RETRY_DELAY,
    };
    let pool = AppState::new(api, false).pool().clone();
    match LaneOwner::acquire(&pool, Lane::Design).await {
        Ok(Some(owner)) => {
            let handler = handler(pool.clone(), Arc::new(llm), options);
            let runner = Runner::new(
                pool,
                owner,
                handler,
                RunnerOptions {
                    concurrency: settings.concurrency,
                    ..RunnerOptions::default()
                },
            );
            // A job cut short goes back to the queue, and goes on from what it stored.
            crate::jobs::spawn_background(|stop| runner.run(stop));
        }
        Ok(None) => tracing::warn!("another process runs the design lane"),
        Err(error) => tracing::error!(%error, "the design lane is not run"),
    }
}
