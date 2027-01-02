//! What a job may spend (SDD-191, ADR-019 E8): a budget by its kind and its number of screens, which is
//! what it reserves of the day's design quota. The closing margins follow the size of the budget, what
//! earlier attempts spent is not spent again, and a design that does not fit says how many screens do.

use std::sync::atomic::Ordering;

use chrono::NaiveDate;
use prdm_agent::Llm;
use serde_json::{json, Value};

use super::{job::failure, run::Run};
use crate::{
    jobs::JobError,
    quotas::{self, Breakdown, Bucket},
};

pub(super) const BUDGET_EVENT: &str = "budget";
pub(super) const PLAN_FIT_EVENT: &str = "plan_fit";
/// What the job holds of the day's quota, stored so that an attempt that takes over from a dead process
/// can give it back. Zero tokens once it was settled.
pub(super) const RESERVATION_EVENT: &str = "reservation";
/// What the job may spend over all its attempts, for who follows it (`design/job_written.rs`).
const TOTAL_EVENT: &str = "job_budget";

/// The closing margins of a budget of one unit: a new screen or a change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Margins {
    pub unit: u64,
    /// With less than this left the last answer is asked for without tools.
    pub headroom: u64,
    /// With less than this left the designer is told to close what it is writing.
    pub wrap_up_below: u64,
    /// Less than this and a correction could only answer without tools.
    pub min_revision: u64,
    /// What a turn's closing call may cost beyond what was left for it: kept apart from a correction.
    pub closing_overrun: u64,
}

impl Margins {
    pub(super) fn of(unit: u64) -> Self {
        let headroom = unit / 10;
        Self {
            unit,
            headroom,
            wrap_up_below: headroom + unit * 3 / 40,
            min_revision: headroom + headroom / 4,
            closing_overrun: headroom + headroom.min(16_000),
        }
    }
}

/// What an attempt that never settled left reserved, and what it spent of it.
#[derive(Debug, Default)]
pub(super) struct Unsettled {
    held: Option<(NaiveDate, u64)>,
    spent: u64,
}

impl Unsettled {
    /// Follows the stored events of a job, in order.
    pub(super) fn read(&mut self, event: &Value) {
        match event["type"].as_str() {
            Some("usage") => self.spent += event["totalTokens"].as_u64().unwrap_or(0),
            Some(RESERVATION_EVENT) => {
                let tokens = event["tokens"].as_u64().filter(|tokens| *tokens > 0);
                let day = event["day"].as_str().and_then(|day| day.parse().ok());
                self.held = day.zip(tokens);
                if self.held.is_none() {
                    self.spent = 0;
                }
            }
            _ => {}
        }
    }
}

/// What the job holds of the day's quota.
#[derive(Debug)]
pub(super) struct Reservation {
    pub day: NaiveDate,
    pub tokens: u64,
}

fn signed(tokens: u64) -> i64 {
    i64::try_from(tokens).unwrap_or(i64::MAX)
}

impl<L: Llm> Run<L> {
    /// Takes `tokens` more of today's design quota; `false` when they are not there.
    async fn take(&mut self, tokens: u64) -> Result<bool, JobError> {
        if tokens == 0 {
            return Ok(true);
        }
        let taken = quotas::reserve(
            self.pool(),
            self.org(),
            signed(tokens),
            &self.llm.shared.options.quotas,
            self.reservation.day,
            Bucket::Design,
        )
        .await
        .map_err(super::job::internal)?
        .is_ok();
        if taken {
            self.reservation.tokens += tokens;
            self.store_reservation(self.reservation.tokens).await?;
        }
        Ok(taken)
    }

    async fn store_reservation(&self, tokens: u64) -> Result<(), JobError> {
        let day = self.reservation.day.to_string();
        self.emit(&json!({ "type": RESERVATION_EVENT, "day": day, "tokens": tokens }))
            .await
    }

    /// Settles what a dead process left reserved: what it spent stays spent, the rest is free again.
    pub(super) async fn release(&self, left: Unsettled) -> Result<(), JobError> {
        let Some((day, tokens)) = left.held else {
            return Ok(());
        };
        // Said first: failing in between keeps it reserved rather than giving it back twice.
        self.store_reservation(0).await?;
        quotas::reconcile(
            self.pool(),
            self.org(),
            signed(tokens),
            signed(left.spent),
            day,
            Bucket::Design,
            Breakdown::default(),
        )
        .await
        .map_err(super::job::internal)
    }

    /// Before anything is asked of the model: one unit of budget has to be in today's quota. What earlier
    /// attempts of the job spent is part of it.
    pub(super) async fn reserve_unit(&mut self, change: bool) -> Result<(), JobError> {
        let options = &self.llm.shared.options;
        let unit = if change {
            options.change_budget
        } else {
            options.screen_budget
        };
        // A day that allows less than a unit allows a smaller one, never none at all.
        let day = options
            .quotas
            .daily_design_per_org
            .min(options.quotas.daily_global);
        let unit = unit.min(u64::try_from(day).unwrap_or(0));
        self.margins = Margins::of(unit);
        let prior = self.llm.prior;
        if !self.take(unit.saturating_sub(prior)).await? {
            // It comes back tomorrow: there is nothing to retry now.
            return Err(failure("quota_exhausted"));
        }
        self.set_total(prior + self.reservation.tokens).await
    }

    async fn set_total(&self, total: u64) -> Result<(), JobError> {
        self.llm.total.store(total, Ordering::Relaxed);
        self.emit(&json!({ "type": TOTAL_EVENT, "budget": total }))
            .await
    }

    /// Widens the reservation once the plan says how many screens there are, and says how many of them it
    /// is enough for.
    pub(super) async fn fit_screens(&mut self) -> Result<usize, JobError> {
        let of = self.planned_screens().len();
        let prior = self.llm.prior;
        let mut fit = of;
        while fit > self.done.len() {
            let need = (self.margins.unit.saturating_mul(fit as u64)).saturating_sub(prior);
            if self
                .take(need.saturating_sub(self.reservation.tokens))
                .await?
            {
                break;
            }
            fit -= 1;
        }
        self.set_total(prior + self.reservation.tokens).await?;
        if fit < of {
            self.emit(&json!({ "type": PLAN_FIT_EVENT, "screens": of, "fit": fit }))
                .await?;
        }
        Ok(fit)
    }

    /// What the job may still spend, over all its attempts, beyond the `charged` of this one.
    pub(super) fn left_of_total(&self, charged: u64) -> u64 {
        self.reservation.tokens.saturating_sub(charged)
    }

    /// Settles the quota by what was really spent.
    pub(super) async fn settle_quota(&self, charged: u64) -> Result<(), JobError> {
        let mut breakdown = Breakdown::default();
        let count = |tokens: Option<u64>| signed(tokens.unwrap_or(0));
        for usage in self.llm.usages() {
            breakdown.cache_hit += count(usage.cache_hit_tokens);
            breakdown.cache_miss += count(usage.cache_miss_tokens);
            breakdown.reasoning += count(usage.reasoning_tokens);
        }
        self.store_reservation(0).await?;
        quotas::reconcile(
            self.pool(),
            self.org(),
            signed(self.reservation.tokens),
            signed(charged),
            self.reservation.day,
            Bucket::Design,
            breakdown,
        )
        .await
        .map_err(super::job::internal)
    }
}

#[cfg(test)]
mod tests {
    use super::Margins;

    #[test]
    fn the_closing_margins_follow_the_budget() {
        let screen = Margins::of(400_000);
        assert_eq!((screen.headroom, screen.wrap_up_below), (40_000, 70_000));
        let change = Margins::of(150_000);
        assert_eq!((change.headroom, change.wrap_up_below), (15_000, 26_250));
    }
}
