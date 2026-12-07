//! Pilot readiness phase 6: warnings before access lapses, sent by a job.
//!
//! Access never waits for this job. A read compares a condition's date, and a run compares a grant's review date, when they happen. The
//! job only tells people in time, so the access can be renewed before it closes.
//!
//! - **An automation's grant.** The owner is told `REMIND_DAYS` before a grant reaches its review date, once for the flow, naming one
//!   dataset and how many others. A grant that has lapsed is told once, whether this job or a run meets it first. That was told only by
//!   a run, so a flow that never ran again was never told.
//! - **A condition on a person.** The person, and the holders of the position that owns the condition, are told `REMIND_DAYS` before its
//!   last day, and once it has passed. Each date is told once. A new date is told again.
//!
//! A notice names a dataset, a person and a count of days, never a row or a value.
use crate::notifications::{notify, Count, DatasetRef, Flag, Notice, PersonRef, Recipients};
use crate::state::SharedState;
use chrono::{DateTime, Duration, Utc};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

/// How many days ahead a warning is sent.
pub const REMIND_DAYS: i32 = 14;
/// A condition that lapsed more than this many days ago is not told. It keeps a first run after an upgrade from telling old lapses.
const LAPSED_WITHIN_DAYS: i64 = 7;
/// The most flows a run tells of a lapse.
const BATCH: i64 = 500;

/// Whole days from `now` to `at`, counting a part of a day as a day.
fn days_until(at: DateTime<Utc>, now: DateTime<Utc>) -> u32 {
    let secs = (at - now).num_seconds().max(0);
    u32::try_from((secs + 86_399) / 86_400).unwrap_or(u32::MAX)
}

/// Tells the owners of automations whose grants are near their review date, once for each flow.
fn remind_grants(state: &SharedState, now: DateTime<Utc>) -> Result<usize, String> {
    let claimed = state.repository.claim_grant_reminders(REMIND_DAYS).map_err(|e| e.to_string())?;
    let mut by_flow: BTreeMap<String, Vec<(uuid::Uuid, String, DateTime<Utc>)>> = BTreeMap::new();
    for (id, flow, dataset, at) in claimed {
        by_flow.entry(flow).or_default().push((id, dataset, at));
    }
    let mut told = 0;
    for (flow, grants) in by_flow {
        let ids: Vec<uuid::Uuid> = grants.iter().map(|g| g.0).collect();
        let datasets: BTreeSet<&String> = grants.iter().map(|g| &g.1).collect();
        let soonest = grants.iter().map(|g| g.2).min().unwrap_or(now);
        let Some(first) = datasets.iter().next() else { continue };
        let su = match state.repository.system_user(&flow) {
            Ok(Some(su)) => su,
            _ => continue,
        };
        let notice = Notice::SystemGrantLapsing { dataset: DatasetRef((*first).clone()), days: Count(days_until(soonest, now)), others: Count(u32::try_from(datasets.len() - 1).unwrap_or(u32::MAX)) };
        match notify(state, &crate::service::system_users::owners_of(state, &su), None, &notice) {
            Ok(_) => told += 1,
            Err(e) => {
                eprintln!("Warning: the owner of {flow} could not be warned its grants lapse soon: {e}");
                let _ = state.repository.release_grant_reminders(ids);
            }
        }
    }
    Ok(told)
}

/// Tells the owners of automations whose grants lapsed with no run to meet them.
fn tell_lapses(state: &SharedState) -> Result<usize, String> {
    let flows = state.repository.flows_with_untold_lapses(BATCH).map_err(|e| e.to_string())?;
    for flow in &flows {
        if let Ok(Some(su)) = state.repository.system_user(flow) {
            crate::service::system_users::tell_owner(state, &su);
        }
    }
    Ok(flows.len())
}

/// The people who hold the position that owns a condition, from the setting `sensitivity.conditions`.
fn owners_of_condition(state: &SharedState, id: &str) -> Vec<String> {
    let owner = state
        .settings
        .read()
        .ok()
        .and_then(|s| s.get("sensitivity.conditions").and_then(|v| v.as_array().and_then(|a| a.iter().find(|c| c["id"] == id).and_then(|c| c["owner"].as_str().map(str::to_string)))));
    let Some(owner) = owner else { return Vec::new() };
    state.repository.all_holders().map(|h| h.into_iter().filter(|h| h.position_key.as_deref() == Some(owner.as_str())).map(|h| h.eppn.to_lowercase()).collect::<BTreeSet<_>>().into_iter().collect()).unwrap_or_default()
}

/// Tells people of conditions that end within `REMIND_DAYS` or ended lately, once for each date and kind.
fn remind_conditions(state: &SharedState, now: DateTime<Utc>) -> Result<usize, String> {
    let today = now.date_naive();
    let ending = state
        .repository
        .conditions_ending(today - Duration::days(LAPSED_WITHIN_DAYS), today + Duration::days(i64::from(REMIND_DAYS)))
        .map_err(|e| e.to_string())?;
    let mut told = 0;
    for (eppn, id, until) in ending {
        let lapsed = until < today;
        let kind = if lapsed { "lapsed" } else { "before" };
        if !state.repository.claim_condition_notice(&eppn, &id, until, kind).map_err(|e| e.to_string())? {
            continue;
        }
        // The date is the last day the condition holds, so it holds for the days to it and the day itself.
        let days = u32::try_from((until - today).num_days() + 1).unwrap_or(0);
        let mut people = owners_of_condition(state, &id);
        people.push(eppn.clone());
        let notice = Notice::ConditionLapsing { person: PersonRef(eppn.clone()), days: Count(days), lapsed: Flag(lapsed) };
        match notify(state, &Recipients::People(people), None, &notice) {
            Ok(_) => told += 1,
            Err(e) => {
                eprintln!("Warning: a condition of {eppn} could not be told: {e}");
                let _ = state.repository.release_condition_notice(&eppn, &id, until, kind);
            }
        }
    }
    Ok(told)
}

/// Sends every warning that is due at `now`. Returns how many notices were made. The time is an argument, so a test never waits for a date.
pub fn remind_due(state: &SharedState, now: DateTime<Utc>) -> Result<Value, String> {
    let grants = remind_grants(state, now)?;
    let lapses = tell_lapses(state)?;
    let conditions = remind_conditions(state, now)?;
    Ok(json!({ "grants_reminded": grants, "lapses_told": lapses, "conditions_told": conditions }))
}

/// The `remind_lapses` job, run every hour.
pub fn remind_job(ctx: &crate::jobs::JobCtx, _payload: Value) -> Result<Value, crate::jobs::JobError> {
    let state = ctx.state().ok_or_else(|| crate::jobs::JobError::Permanent("warning of a lapse needs the server's state, and this runner has none".to_string()))?;
    remind_due(state, Utc::now()).map_err(crate::jobs::JobError::Retry)
}
