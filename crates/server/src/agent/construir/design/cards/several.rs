//! `generate_design` with several new designs on one card (SDD-192 E9): one design and one job each,
//! generated one after another. The queue takes all of them or none; the day's limit, the first that fit.

use std::fmt::Write as _;

use chrono::{NaiveTime, Utc};
use serde_json::{json, Value};
use uuid::Uuid;

use super::super::super::cards::{Applying, Failed, Made, MAX_QUEUED_JOBS};
use crate::{
    design::NewDesign,
    error::ApiError,
    jobs::{JobsError, Limit, Queue},
    quotas,
};

/// `General, Miembros y Auditoría`.
fn listed(titles: &[&str]) -> String {
    match titles {
        [] => String::new(),
        [one] => (*one).to_owned(),
        [first @ .., last] => format!("{} y {last}", first.join(", ")),
    }
}

/// What the server says once it queued the first `queued` of `titles`.
fn said(titles: &[&str], queued: usize) -> String {
    let (made, left) = titles.split_at(queued.min(titles.len()));
    let mut said = format!(
        "Encolé {} {}: {}. Se generan de a uno.",
        made.len(),
        if made.len() == 1 {
            "diseño"
        } else {
            "diseños"
        },
        listed(made),
    );
    if !left.is_empty() {
        let _ = write!(said, " El cupo de hoy no alcanzó para: {}.", listed(left));
    }
    said
}

pub(in crate::agent::construir) async fn several_designs(
    applying: &mut Applying<'_>,
    card: &Value,
    document: Option<Uuid>,
) -> Result<Made, Failed> {
    let (state, access) = (applying.state, applying.access);
    let wanted: Vec<&Value> = std::iter::once(card)
        .chain(card["alsoDesigns"].as_array().into_iter().flatten())
        .collect();
    let designs: Vec<(NewDesign<'_>, Value)> = wanted
        .iter()
        .map(|wanted| {
            let design = NewDesign {
                conversation: Some(applying.conversation),
                document,
                section_anchor: document.and(wanted["sectionAnchor"].as_str()),
                ..NewDesign::new(
                    applying.project,
                    wanted["title"].as_str().unwrap_or_default(),
                    wanted["designKind"].as_str().unwrap_or_default(),
                    &access.user_id,
                )
            };
            (design, json!({ "brief": wanted["brief"] }))
        })
        .collect();
    // As many as the card said today's quota covers: by jobs and by tokens.
    let day = Utc::now().date_naive();
    let (_, spent) = quotas::usage(state.pool(), &access.org_id, day)
        .await
        .map_err(|error| Failed::NothingMade(error.into()))?;
    let env = &state.settings().design_env;
    let covered = usize::try_from(env.screens_left(0, spent)).unwrap_or(0);
    let limited = |message| Failed::NothingMade(ApiError::rate_limited_because(message));
    if covered == 0 {
        return Err(limited("today's design quota does not cover any screen"));
    }
    let designs = &designs[..designs.len().min(covered)];
    let limit = Limit {
        since: day.and_time(NaiveTime::MIN).and_utc(),
        max: env.jobs_per_day(),
        max_queued: Some(MAX_QUEUED_JOBS),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    };
    let jobs = Queue::new(state.pool().clone(), &access.org_id)
        .create_with_new_designs(designs, &access.user_id, &limit)
        .await
        .map_err(|error| match error {
            JobsError::Database(error) => Failed::NothingMade(error.into()),
            JobsError::QueueFull | JobsError::DesignBusy => limited(
                "these designs do not all fit in the queue; wait for one to finish or cancel one",
            ),
        })?;
    if jobs.is_empty() {
        return Err(limited("this organization has used its daily design jobs"));
    }
    let ids: Vec<String> = jobs.iter().map(|job| job.design_id.to_string()).collect();
    for (id, wanted) in ids.iter().zip(&wanted) {
        let metadata = json!({ "kind": wanted["designKind"], "via": "construir" });
        applying.audit("design.requested", id, metadata).await;
    }
    let titles: Vec<&str> = wanted.iter().filter_map(|w| w["title"].as_str()).collect();
    Ok(Made {
        user_message: format!("Confirmé: se encolaron los diseños {}.", ids.join(", ")),
        reply: Some(said(&titles, jobs.len())),
        ..Made::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reply_names_what_was_queued_and_what_did_not_fit() {
        let titles = ["General", "Miembros", "Auditoría"];
        assert_eq!(
            said(&titles, 3),
            "Encolé 3 diseños: General, Miembros y Auditoría. Se generan de a uno."
        );
        assert_eq!(
            said(&titles, 1),
            "Encolé 1 diseño: General. Se generan de a uno. El cupo de hoy no alcanzó para: Miembros y Auditoría."
        );
    }
}
