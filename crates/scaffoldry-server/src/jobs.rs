//! A durable job queue on PostgreSQL.
//!
//! Work that takes longer than a request becomes a row in `jobs`. Worker threads in this process
//! claim rows with `FOR UPDATE SKIP LOCKED`. Each worker owns one database connection.
//!
//! Handlers are at-least-once. A worker that stops mid-job loses its lock after a while, and
//! another worker runs the job again from its last checkpoint. Write every handler so it can be
//! resumed, and call `JobCtx::cancelled` between batches. That call also renews the lock, so a
//! single batch must finish well inside `JobConfig::lock_secs`.

use crate::repository::{PostgresRepository, RepositoryError};
use postgres::Client;
use serde::Serialize;
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use uuid::Uuid;

/// Serializes claims, so a per-kind cap is exact when several workers claim at once.
const CLAIM_LOCK: i64 = 742_200;
pub const SCHEDULER_LOCK: i64 = 742_201;
const LOG_LINES: usize = 200;
/// A job never carries these. It stores ids and counts.
const FORBIDDEN_KEYS: [&str; 3] = ["token", "secret", "password"];

#[derive(Debug, thiserror::Error)]
pub enum JobsError {
    #[error("Database error: {0}")]
    Db(#[from] postgres::Error),
    #[error("{0}")]
    Repository(#[from] RepositoryError),
    #[error("Refused: {0}")]
    Refused(String),
    #[error("Conflict: {0}")]
    Conflict(String),
    #[error("Not found: {0}")]
    NotFound(String),
    /// A limit on queued or running jobs. The text is a plain sentence for the person.
    #[error("{0}")]
    Quota(String),
}

/// What a handler returns when it does not succeed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JobError {
    /// Try again later, up to the kind's `max_attempts`.
    Retry(String),
    /// Fail now. Retrying would not help.
    Permanent(String),
    /// The handler saw `cancelled()` and stopped.
    Cancelled,
}

impl From<postgres::Error> for JobError {
    fn from(e: postgres::Error) -> Self {
        JobError::Retry(e.to_string())
    }
}

pub struct JobKind {
    pub name: &'static str,
    /// A plain name for a person, such as `Recalculating a field`.
    pub title: &'static str,
    /// One plain sentence that says what the job does.
    pub description: &'static str,
    pub max_attempts: i32,
    pub max_concurrent: usize,
    pub run: fn(&JobCtx, Value) -> Result<Value, JobError>,
}

/// Every kind of job this server can run. Later briefs add one entry each.
pub static JOB_KINDS: &[JobKind] = &[
    JobKind {
        name: "seal_receipts",
        title: "Sealing access receipts",
        description: "Hashes the access receipts written since the last batch into one sealed batch and writes one ledger entry for it.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::receipts::seal_job,
    },
    JobKind {
        name: "build_index",
        title: "Preparing a sort or filter",
        description: "Builds the lookup that makes sorting and filtering this field fast.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::index_jobs::build_index,
    },
    JobKind {
        name: "build_anchors",
        title: "Preparing a long list",
        description: "Marks every thousandth row of a view so that jumping to any row of a very large table is fast.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::index_jobs::build_anchors,
    },
    JobKind {
        name: "recompute_flags",
        title: "Updating sensitivity flags",
        description: "Sets the stored sensitivity flag of every record of a table again after a label changes, and the table is treated as protected until it has finished.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::index_jobs::recompute_flags,
    },
    JobKind {
        name: "recalc_owners",
        title: "Updating linked totals",
        description: "Recalculates the totals and formulas on records that link to a changed record.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::calc_jobs::recalc_owners,
    },
    JobKind {
        name: "recalc_field",
        title: "Recalculating a field",
        description: "Writes a calculated field's values again after its definition changed.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::calc_jobs::recalc_field,
    },
    JobKind {
        name: "convert_preview",
        title: "Checking a type change",
        description: "Counts what would change or be lost if a field changed type, without changing anything.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::calc_jobs::convert_preview,
    },
    JobKind {
        name: "relation_preview",
        title: "Checking a value join",
        description: "Counts the records a value join matches to exactly one record, to none and to several, without changing anything.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::calc_jobs::relation_preview,
    },
    JobKind {
        name: "convert_relation_to_link",
        title: "Turning a value join into links",
        description: "Links each record to the one record its text matched, leaves the others blank, and keeps the old text in history.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::calc_jobs::convert_relation_to_link,
    },
    JobKind {
        name: "convert_field",
        title: "Changing a field's type",
        description: "Converts every value in a field to its new type and records the change in history.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::calc_jobs::convert_field,
    },
    JobKind {
        name: "convert_select_options",
        title: "Converting select options",
        description: "Converts legacy string values in select fields to option IDs.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::calc_jobs::convert_select_options,
    },
    JobKind {
        name: "sync_due_connections",
        title: "Syncing data connections",
        description: "Runs each data connection whose schedule is due, copying its source into its read-only dataset and recording what changed.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::connections::sync_due_job,
    },
    JobKind {
        name: "deliver_webhooks",
        title: "Sending webhooks",
        description: "Signs and sends the webhook deliveries that are due through the outbound allowlist, and schedules each failed one to try again.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::webhooks::deliver_job,
    },
    JobKind {
        name: "purge_webhook_deliveries",
        title: "Trimming webhook call logs",
        description: "Keeps the newest 200 finished deliveries of each webhook and removes the older ones.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::webhooks::purge_job,
    },
    JobKind {
        name: "purge_expired",
        title: "Destroying what retention has expired",
        description: "Destroys trashed records, history and retired values that their retention policy no longer keeps, and leaves a certificate.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::purge::purge_expired,
    },
    JobKind {
        name: "pin_hold",
        title: "Pinning the records a legal hold names",
        description: "Lists the records a new legal hold matches now, so that none of them is ever destroyed while the hold stands.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::holds::pin_hold,
    },
    JobKind {
        name: "hold_preview",
        title: "Counting what a legal hold would cover",
        description: "Counts, before a hold is placed, how many records it would cover and in how many apps.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::holds::hold_preview,
    },
    JobKind {
        name: "purge_notifications",
        title: "Clearing old notices",
        description: "Deletes notices read more than 90 days ago, and any notice older than a year.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::notifications::purge_job,
    },
    JobKind {
        name: "scan_records",
        title: "Scanning records for sensitive content",
        description: "Reads one table in batches and records where the organization's detectors match, as counts and record ids and never a value.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::content_scan::scan_job,
    },
    JobKind {
        name: "review_records",
        title: "Reviewing records for categories they should carry",
        description: "Reads one dataset in batches and proposes, as counts and record ids and never a value, where a row matches a category it does not carry, and changes no tag and no access.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::content_review::review_job,
    },
    JobKind {
        name: "scan_file_content",
        title: "Reading a file for sensitive content",
        description: "Reads the text of a plain-text attachment after the antivirus scan and records where the organization's detectors match, as counts and never a value.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::content_scan::file_job,
    },
    JobKind {
        name: "purge_guests",
        title: "Removing unused guests",
        description: "Removes guests who made no record and have not been seen for 90 days.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::guest_admin::purge_job,
    },
    JobKind {
        name: "send_email",
        title: "Sending mail",
        description: "Sends the mail that is due through the institution's mail server, and tries again later when it fails.",
        max_attempts: 1,
        max_concurrent: 1,
        run: crate::mail::send_email_job,
    },
    JobKind {
        name: "send_digests",
        title: "Sending digests",
        description: "Sends each person one mail with the notices waiting for their daily digest, at 07:00 in the institution's zone.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::mail::send_digests_job,
    },
    JobKind {
        name: "fire_schedules",
        title: "Starting scheduled flows",
        description: "Starts each flow whose daily, weekly or monthly time came, once for each time, in the institution's zone.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::flow_chains::fire_schedules_job,
    },
    JobKind {
        name: "fire_timers",
        title: "Applying process timers",
        description: "Reminds, escalates or fails each waiting step whose timer came due, once, and never decides one.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::process_timers::fire_timers_job,
    },
    JobKind {
        name: "remind_requests",
        title: "Reminding stewards of waiting requests",
        description: "Tells the people a request for access to a catalog dataset waits for that it still waits, once for each three days, and decides nothing.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::access_requests::remind_job,
    },
    JobKind {
        name: "apply_label_changes",
        title: "Applying scheduled label changes",
        description: "Applies each scheduled change to who may read a dataset whose date has come and whose plan the steward approved, and each change held for new work only whose open work has ended, once, with one ledger entry, and decides nothing.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::label_changes::schedule::apply_job,
    },
    JobKind {
        name: "remind_lapses",
        title: "Warning of access that lapses",
        description: "Tells the owner of an automation before a grant reaches its review date and once it has, and tells a person and the condition's owners before a condition ends and once it has, and changes no access.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::lapses::remind_job,
    },
    JobKind {
        name: "end_row_shares",
        title: "Ending row shares on their dates",
        description: "Ends each approved row share whose date has come, once, with one ledger entry, and tells the owners of the rows.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::row_shares::end_job,
    },
    JobKind {
        name: "reresolve_work",
        title: "Updating My Work",
        description: "Resolves who acts on each waiting step again after a change to who holds what, and opens or closes their work items.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::work::reresolve_job,
    },
    JobKind {
        name: "reconcile_work",
        title: "Checking My Work",
        description: "Resolves every waiting step live each night and repairs any work item that differs, counting the repairs.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::work::reconcile_job,
    },
    JobKind {
        name: "scan_date_triggers",
        title: "Starting processes on their dates",
        description: "Starts each process whose date trigger came due since the last scan, once for each record and date, reading the date field's index.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::service::date_triggers::scan_job,
    },
    JobKind {
        name: "library_fetch",
        title: "Checking policy sources",
        description: "Fetches the web sources of the policy library that are due, at most once a day each, and marks the rules whose cited passages left them.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::library_fetch::library_fetch_job,
    },
    JobKind {
        name: "purge_orphan_blobs",
        title: "Removing files no record holds",
        description: "Deletes stored files that no record has referred to for a day, and records only how many in the ledger.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::purge::purge_orphan_blobs,
    },
    JobKind {
        name: "retention_preview",
        title: "Previewing a retention policy",
        description: "Counts, for each app, what the next purge would destroy under a proposed policy, and destroys nothing.",
        max_attempts: 3,
        max_concurrent: 2,
        run: crate::purge::retention_preview,
    },
    JobKind {
        name: "purge_jobs",
        title: "Clearing old job records",
        description: "Deletes finished jobs after 30 days and failed jobs after 90 days.",
        max_attempts: 3,
        max_concurrent: 1,
        run: purge_jobs,
    },
    JobKind {
        name: "recalc_volatile",
        title: "Recalculating volatile formulas",
        description: "Recomputes TODAY() and NOW() formulas nightly across all tables.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::calc_jobs::recalc_volatile,
    },
    JobKind {
        name: "scan_file",
        title: "Scanning a file",
        description: "Sends an uploaded file to the virus scanner and records the result.",
        max_attempts: 3,
        max_concurrent: 2,
        run: scan_file,
    },
    JobKind {
        name: "expire_trials",
        title: "Ending old trial copies",
        description: "Destroys trial copies of proposed apps that nobody has opened for the number of days in the settings.",
        max_attempts: 3,
        max_concurrent: 1,
        run: expire_trials,
    },
    JobKind {
        name: "purge_unattached_files",
        title: "Clearing unused uploads",
        description: "Deletes files that were uploaded and never added to a record within 24 hours.",
        max_attempts: 3,
        max_concurrent: 1,
        run: purge_unattached_files,
    },
    JobKind {
        name: "import_analyze",
        title: "Analyzing imported file",
        description: "Detects file columns, encoding, and types for import.",
        max_attempts: 2,
        max_concurrent: 2,
        run: crate::import_jobs::import_analyze,
    },
    JobKind {
        name: "import_validate",
        title: "Checking import rows",
        description: "Validates imported rows against schema, links, and access rules.",
        max_attempts: 2,
        max_concurrent: 2,
        run: crate::import_jobs::import_validate,
    },
    JobKind {
        name: "import_run",
        title: "Importing records",
        description: "Imports records into table in batches with checkpoints.",
        max_attempts: 3,
        max_concurrent: 1,
        run: crate::import_jobs::import_run,
    },
    JobKind {
        name: "snapshot_take",
        title: "Taking a snapshot",
        description: "Writes an app's definition and every record to a compressed file, and finishes an approval that was waiting for it.",
        max_attempts: 1,
        max_concurrent: 1,
        run: crate::snapshot_jobs::snapshot_take,
    },
    JobKind {
        name: "snapshot_restore",
        title: "Restoring a snapshot",
        description: "Loads a snapshot's records into a new, empty app with new record ids.",
        max_attempts: 2,
        max_concurrent: 1,
        run: crate::snapshot_jobs::snapshot_restore,
    },
    JobKind {
        name: "export_run",
        title: "Exporting records",
        description: "Streams records to an export file with scope and redaction rules applied.",
        max_attempts: 2,
        max_concurrent: 2,
        run: crate::export_jobs::export_run,
    },
];

/// A job that reached its end, for `JobConfig::on_finish`.
#[derive(Debug, Clone)]
pub struct FinishedJob {
    pub id: Uuid,
    pub kind: String,
    pub created_by: String,
    pub failed: bool,
    pub payload: Value,
    pub result: Option<Value>,
}

/// Called once for each job that ends done or failed (notifications phase 4). The server tells the owner from here.
#[derive(Clone)]
pub struct OnFinish(pub std::sync::Arc<dyn Fn(&FinishedJob) + Send + Sync>);

impl std::fmt::Debug for OnFinish {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("OnFinish")
    }
}

#[derive(Debug, Clone)]
pub struct JobConfig {
    pub workers: usize,
    pub lock_secs: i64,
    pub heartbeat_secs: u64,
    pub recovery_secs: u64,
    pub poll_ms: u64,
    /// Delay before the first, second, and third retry.
    pub backoff_secs: [i64; 3],
    pub scheduler_secs: u64,
    pub on_finish: Option<OnFinish>,
    /// The server's state, for the jobs that start processes: they need the live rules and apps, as a request does.
    pub state: Option<JobState>,
}

/// The server's state, handed to jobs through `JobCtx::state`.
#[derive(Clone)]
pub struct JobState(pub crate::state::SharedState);

impl std::fmt::Debug for JobState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("JobState")
    }
}

impl Default for JobConfig {
    fn default() -> Self {
        let workers = std::env::var("SCAFFOLDRY_JOB_WORKERS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(2);
        Self {
            workers,
            lock_secs: 60,
            heartbeat_secs: 20,
            recovery_secs: 30,
            poll_ms: 500,
            backoff_secs: [30, 300, 1800],
            scheduler_secs: 15,
            on_finish: None,
            state: None,
        }
    }
}

/// What a person may read about a job. The payload and the lock are not part of it.
#[derive(Debug, Clone, Serialize)]
pub struct Job {
    pub id: Uuid,
    pub kind: String,
    /// The kind's plain name. A kind this server does not know reads back under its own name.
    pub title: String,
    pub description: String,
    pub state: String,
    pub progress_done: i64,
    pub progress_total: Option<i64>,
    pub result: Option<Value>,
    pub error: Option<String>,
    pub log: Value,
    pub attempts: i32,
    pub cancel_requested: bool,
    pub created_by: String,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
}

const JOB_COLUMNS: &str = "id, kind, state, progress_done, progress_total, result, error, log, attempts, \
     cancel_requested, created_by, created_at::text, started_at::text, finished_at::text";

/// The plain name and sentence for a kind.
pub fn describe_kind(kind: &str) -> (String, String) {
    match JOB_KINDS.iter().find(|k| k.name == kind) {
        Some(k) => (k.title.to_string(), k.description.to_string()),
        None => (kind.to_string(), String::new()),
    }
}

fn job_from_row(row: &postgres::Row) -> Job {
    let kind: String = row.get(1);
    let (title, description) = describe_kind(&kind);
    Job {
        id: row.get(0),
        kind,
        title,
        description,
        state: row.get(2),
        progress_done: row.get(3),
        progress_total: row.get(4),
        result: row.get(5),
        error: row.get(6),
        log: row.get(7),
        attempts: row.get(8),
        cancel_requested: row.get(9),
        created_by: row.get(10),
        created_at: row.get(11),
        started_at: row.get(12),
        finished_at: row.get(13),
    }
}

/// Refuses a value that holds a key named like a secret, at any depth.
pub fn check_clean(value: &Value) -> Result<(), String> {
    match value {
        Value::Object(map) => {
            for (key, inner) in map {
                if FORBIDDEN_KEYS.contains(&key.to_lowercase().as_str()) {
                    return Err(format!("a job may not carry a key named '{key}'. Store ids and counts"));
                }
                check_clean(inner)?;
            }
            Ok(())
        }
        Value::Array(items) => items.iter().try_for_each(check_clean),
        _ => Ok(()),
    }
}

/// The most jobs one person may have queued or running.
const DEFAULT_USER_LIMIT: i64 = 5;
/// The most jobs the whole server may have queued.
const DEFAULT_QUEUE_LIMIT: i64 = 500;

fn limit(variable: &str, default: i64) -> i64 {
    std::env::var(variable).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

/// A plain sentence when `created_by` may not add a job, or `None`. The limits can be raised with
/// `SCAFFOLDRY_JOB_LIMIT_PER_USER` and `SCAFFOLDRY_JOB_LIMIT_QUEUED`.
fn over_quota<C: postgres::GenericClient>(c: &mut C, created_by: &str) -> Result<Option<String>, postgres::Error> {
    let per_user = limit("SCAFFOLDRY_JOB_LIMIT_PER_USER", DEFAULT_USER_LIMIT);
    let queued_limit = limit("SCAFFOLDRY_JOB_LIMIT_QUEUED", DEFAULT_QUEUE_LIMIT);
    let mine: i64 = c
        .query_one("SELECT count(*) FROM jobs WHERE created_by = $1 AND state IN ('queued', 'running')", &[&created_by])?
        .get(0);
    if mine >= per_user {
        return Ok(Some(format!(
            "You already have {per_user} jobs waiting or running. Wait for one to finish, or cancel one."
        )));
    }
    let queued: i64 = c.query_one("SELECT count(*) FROM jobs WHERE state = 'queued'", &[]).map(|r| r.get(0))?;
    if queued >= queued_limit {
        return Ok(Some("The server is busy with queued work. Try again in a few minutes.".to_string()));
    }
    Ok(None)
}

/// Adds a job, or returns the live job that holds the dedupe key. `Err(message)` is a limit. A job
/// that already holds the key is returned before the limits are checked, because it is not a new job.
fn insert_job<C: postgres::GenericClient>(
    c: &mut C,
    kind: &str,
    payload: &Value,
    created_by: &str,
    key: Option<&str>,
) -> Result<Result<Uuid, String>, postgres::Error> {
    for _ in 0..3 {
        if let Some(k) = key {
            let live = c.query_opt("SELECT id FROM jobs WHERE dedupe_key = $1 AND state IN ('queued', 'running')", &[&k])?;
            if let Some(row) = live {
                return Ok(Ok(row.get(0)));
            }
        }
        if let Some(refusal) = over_quota(c, created_by)? {
            return Ok(Err(refusal));
        }
        let id = Uuid::new_v4();
        let inserted = c.query_opt(
            "INSERT INTO jobs (id, kind, payload, created_by, dedupe_key) VALUES ($1, $2, $3, $4, $5) \
             ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND state IN ('queued', 'running') \
             DO NOTHING RETURNING id",
            &[&id, &kind, payload, &created_by, &key],
        )?;
        if let Some(row) = inserted {
            return Ok(Ok(row.get(0)));
        }
        // Another insert took the key between the read and the write. Read again.
    }
    Ok(Err("The job could not be added. Try again.".to_string()))
}

/// The one way to create a job. With a `dedupe_key`, a queued or running job that holds the
/// key is returned instead of a new one. A person with 5 jobs queued or running, or a server with
/// 500 queued, is refused with `JobsError::Quota`.
pub fn enqueue(
    repo: &PostgresRepository,
    kind: &str,
    payload: Value,
    created_by: &str,
    dedupe_key: Option<&str>,
) -> Result<Uuid, JobsError> {
    check_clean(&payload).map_err(JobsError::Refused)?;
    let kind = kind.to_string();
    let created_by = created_by.to_string();
    let key = dedupe_key.map(str::to_string);
    let outcome = repo.with_client(move |c| Ok(insert_job(c, &kind, &payload, &created_by, key.as_deref())?))?;
    outcome.map_err(JobsError::Quota)
}

/// `enqueue` inside the caller's transaction, so the job exists if and only if the transaction commits.
pub(crate) fn enqueue_in_tx(
    tx: &mut postgres::Transaction<'_>,
    kind: &str,
    payload: &Value,
    created_by: &str,
    dedupe_key: Option<&str>,
) -> Result<Uuid, RepositoryError> {
    check_clean(payload).map_err(RepositoryError::NotFound)?;
    insert_job(tx, kind, payload, created_by, dedupe_key)?.map_err(RepositoryError::Quota)
}

/// A job that a change in force needs, so a limit must not refuse it. It is added in the caller's transaction, once for each `payload`:
/// a queued job with the same kind and payload is returned instead of a new one. A running job does not count, because it may have
/// read what it works from before this change. The check and the insert are made under a lock on the payload, so two changes that
/// arrive together queue one job.
pub(crate) fn enqueue_once_in_tx(tx: &mut postgres::Transaction<'_>, kind: &str, payload: &Value, created_by: &str) -> Result<Uuid, RepositoryError> {
    check_clean(payload).map_err(RepositoryError::NotFound)?;
    let key = format!("{kind}:{payload}");
    tx.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", &[&key])?;
    if let Some(row) = tx.query_opt("SELECT id FROM jobs WHERE kind = $1 AND state = 'queued' AND payload = $2", &[&kind, payload])? {
        return Ok(row.get(0));
    }
    let id = Uuid::new_v4();
    tx.execute("INSERT INTO jobs (id, kind, payload, created_by) VALUES ($1, $2, $3, $4)", &[&id, &kind, payload, &created_by])?;
    Ok(id)
}

pub fn get_job(repo: &PostgresRepository, id: Uuid) -> Result<Option<Job>, JobsError> {
    Ok(repo.with_client(move |c| {
        let row = c.query_opt(&format!("SELECT {JOB_COLUMNS} FROM jobs WHERE id = $1"), &[&id])?;
        Ok(row.map(|r| job_from_row(&r)))
    })?)
}

/// The caller's own jobs, newest first.
pub fn list_jobs(repo: &PostgresRepository, created_by: &str, limit: i64, offset: i64) -> Result<Vec<Job>, JobsError> {
    let created_by = created_by.to_string();
    Ok(repo.with_client(move |c| {
        let rows = c.query(
            &format!(
                "SELECT {JOB_COLUMNS} FROM jobs WHERE created_by = $1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3"
            ),
            &[&created_by, &limit, &offset],
        )?;
        Ok(rows.iter().map(job_from_row).collect())
    })?)
}

/// A queued job is cancelled at once. A running job is asked to stop at its next batch.
/// A finished job is left alone.
pub fn cancel_job(repo: &PostgresRepository, id: Uuid) -> Result<Option<Job>, JobsError> {
    Ok(repo.with_client(move |c| {
        let row = c.query_opt(
            &format!(
                "UPDATE jobs SET \
                   state = CASE WHEN state = 'queued' THEN 'cancelled' ELSE state END, \
                   cancel_requested = CASE WHEN state IN ('queued', 'running') THEN TRUE ELSE cancel_requested END, \
                   finished_at = CASE WHEN state = 'queued' THEN NOW() ELSE finished_at END \
                 WHERE id = $1 RETURNING {JOB_COLUMNS}"
            ),
            &[&id],
        )?;
        Ok(row.map(|r| job_from_row(&r)))
    })?)
}


/// Registers the nightly recalc_volatile schedule in the given IANA timezone.
pub fn register_volatile_schedule(
    repo: &PostgresRepository,
    timezone: &str,
) -> Result<(), JobsError> {
    let tz = timezone.to_string();
    repo.with_client(move |c| {
        c.execute(
            "INSERT INTO job_schedules (kind, every_seconds, next_run_at, enabled)              VALUES ('recalc_volatile', 86400, ((CASE                  WHEN (NOW() AT TIME ZONE $1)::time < '00:05:00'::time                  THEN date_trunc('day', NOW() AT TIME ZONE $1) + INTERVAL '5 minutes'                  ELSE date_trunc('day', NOW() AT TIME ZONE $1) + INTERVAL '1 day 5 minutes'              END) AT TIME ZONE $1)::timestamptz, TRUE)              ON CONFLICT (kind) DO UPDATE SET next_run_at = ((CASE                  WHEN (NOW() AT TIME ZONE $1)::time < '00:05:00'::time                  THEN date_trunc('day', NOW() AT TIME ZONE $1) + INTERVAL '5 minutes'                  ELSE date_trunc('day', NOW() AT TIME ZONE $1) + INTERVAL '1 day 5 minutes'              END) AT TIME ZONE $1)::timestamptz",
            &[&tz],
        )?;
        Ok(())
    })?;
    Ok(())
}

/// Registers a schedule that runs once a day at `at` (`HH:MM:SS`) in an IANA timezone. A new time or zone moves the
/// next run, so changing `platform.timezone` takes effect the same day.
pub fn register_daily_schedule(repo: &PostgresRepository, kind: &str, timezone: &str, at: &str) -> Result<(), JobsError> {
    let (kind, tz, at) = (kind.to_string(), timezone.to_string(), at.to_string());
    repo.with_client(move |c| {
        c.execute(
            "INSERT INTO job_schedules (kind, every_seconds, next_run_at, enabled) \
             VALUES ($1, 86400, ((CASE WHEN (NOW() AT TIME ZONE $2::text)::time < $3::text::time \
                 THEN date_trunc('day', NOW() AT TIME ZONE $2::text) + $3::text::time \
                 ELSE date_trunc('day', NOW() AT TIME ZONE $2::text) + INTERVAL '1 day' + $3::text::time END) AT TIME ZONE $2::text)::timestamptz, TRUE) \
             ON CONFLICT (kind) DO UPDATE SET every_seconds = 86400, next_run_at = EXCLUDED.next_run_at",
            &[&kind, &tz, &at],
        )?;
        Ok(())
    })?;
    Ok(())
}

pub fn register_schedule(
    repo: &PostgresRepository,
    kind: &str,
    every_seconds: i32,
) -> Result<(), JobsError> {
    let kind = kind.to_string();
    repo.with_client(move |c| {
        c.execute(
            "INSERT INTO job_schedules (kind, every_seconds, next_run_at, enabled) \
             VALUES ($1, $2, NOW(), TRUE) \
             ON CONFLICT (kind) DO UPDATE SET every_seconds = EXCLUDED.every_seconds \
             WHERE job_schedules.every_seconds != EXCLUDED.every_seconds",
            &[&kind, &every_seconds],
        )?;
        Ok(())
    })?;
    Ok(())
}

pub fn scheduler_tick_client(
    client: &mut Client,
    disabled_kinds: &[String],
) -> Result<usize, JobsError> {
    let mut tx = client.transaction()?;
    let locked: bool = tx
        .query_one("SELECT pg_try_advisory_xact_lock($1)", &[&SCHEDULER_LOCK])?
        .get(0);
    if !locked {
        tx.rollback()?;
        return Ok(0);
    }

    let rows = tx.query(
        "SELECT kind, every_seconds, next_run_at FROM job_schedules \
         WHERE enabled = TRUE AND next_run_at <= NOW() \
         ORDER BY next_run_at FOR UPDATE",
        &[],
    )?;

    let now = chrono::Utc::now();
    let mut spawned = 0;

    for row in rows {
        let kind: String = row.get(0);
        let every_seconds: i32 = row.get(1);
        let old_next_run: chrono::DateTime<chrono::Utc> = row.get(2);

        let elapsed_secs = (now - old_next_run).num_seconds();
        let every_secs = every_seconds as i64;
        let steps = if elapsed_secs < 0 {
            1
        } else {
            (elapsed_secs / every_secs) + 1
        };
        let new_next_run = if kind == "recalc_volatile" {
            let tz_res = tx.query_opt("SELECT value#>>'{}' FROM platform_settings WHERE key = 'platform.timezone'", &[]);
            let tz = tz_res.ok().flatten().and_then(|r| r.get::<_, Option<String>>(0)).unwrap_or_else(|| "UTC".to_string());
            let next_run: chrono::DateTime<chrono::Utc> = tx.query_one(
                "SELECT ((CASE WHEN (NOW() AT TIME ZONE $1)::time < '00:05:00'::time THEN date_trunc('day', NOW() AT TIME ZONE $1) + INTERVAL '5 minutes' ELSE date_trunc('day', NOW() AT TIME ZONE $1) + INTERVAL '1 day 5 minutes' END) AT TIME ZONE $1)::timestamptz",
                &[&tz],
            )?.get(0);
            next_run
        } else {
            old_next_run + chrono::Duration::seconds(steps * every_secs)
        };

        tx.execute(
            "UPDATE job_schedules SET next_run_at = $1 WHERE kind = $2",
            &[&new_next_run, &kind],
        )?;

        if disabled_kinds.contains(&kind) {
            continue;
        }

        let job_id = Uuid::new_v4();
        let inserted = tx.query_opt(
            "INSERT INTO jobs (id, kind, payload, created_by, dedupe_key) \
             VALUES ($1, $2, '{}'::jsonb, 'scheduler@scaffoldry.internal', $2) \
             ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND state IN ('queued', 'running') \
             DO NOTHING RETURNING id",
            &[&job_id, &kind],
        )?;
        if inserted.is_some() {
            spawned += 1;
        }
    }

    tx.commit()?;
    Ok(spawned)
}

pub fn scheduler_tick(
    repo: &PostgresRepository,
    disabled_kinds: &[String],
) -> Result<usize, JobsError> {
    let mut client = repo.dedicated_client()?;
    scheduler_tick_client(&mut client, disabled_kinds)
}

pub fn retry_job(repo: &PostgresRepository, id: Uuid) -> Result<Job, JobsError> {
    repo.with_client(move |c| {
        let existing = c.query_opt(
            &format!("SELECT {JOB_COLUMNS} FROM jobs WHERE id = $1 FOR UPDATE"),
            &[&id],
        )?;
        let Some(row) = existing else {
            return Err(RepositoryError::NotFound(format!("Job {id} not found")));
        };
        let job = job_from_row(&row);
        if job.state != "failed" {
            return Err(RepositoryError::Conflict(format!(
                "Job {id} is in state '{}' and cannot be retried",
                job.state
            )));
        }
        let updated = c.query_one(
            &format!(
                "UPDATE jobs SET state = 'queued', attempts = 0, error = NULL, \
                        finished_at = NULL, run_after = NOW() \
                 WHERE id = $1 RETURNING {JOB_COLUMNS}"
            ),
            &[&id],
        )?;
        Ok(job_from_row(&updated))
    })
    .map_err(|e| match e {
        RepositoryError::Conflict(msg) => JobsError::Conflict(msg),
        RepositoryError::NotFound(msg) => JobsError::NotFound(msg),
        other => JobsError::Repository(other),
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct AdminJobRow {
    pub id: Uuid,
    pub kind: String,
    /// The kind's plain name and sentence, for the panel.
    pub title: String,
    pub description: String,
    pub owner: String,
    pub state: String,
    pub progress: Option<f64>,
    pub attempts: i32,
    pub created: String,
    pub age: i64,
    pub last_log_line: Option<String>,
}

pub fn list_admin_jobs(
    repo: &PostgresRepository,
    state_filter: Option<&str>,
    kind_filter: Option<&str>,
    owner_filter: Option<&str>,
    limit: usize,
    offset: usize,
) -> Result<Vec<AdminJobRow>, JobsError> {
    let state_filter = state_filter.map(str::to_string);
    let kind_filter = kind_filter.map(str::to_string);
    let owner_filter = owner_filter.map(str::to_string);
    let limit = limit as i64;
    let offset = offset as i64;

    Ok(repo.with_client(move |c| {
        let rows = c.query(
            "SELECT id, kind, created_by, state, progress_done, progress_total, attempts, \
                    created_at::text, EXTRACT(EPOCH FROM (NOW() - created_at))::bigint, log \
             FROM jobs \
             WHERE ($1::text IS NULL OR state = $1) \
               AND ($2::text IS NULL OR kind = $2) \
               AND ($3::text IS NULL OR created_by = $3) \
             ORDER BY created_at DESC, id DESC \
             LIMIT $4 OFFSET $5",
            &[&state_filter, &kind_filter, &owner_filter, &limit, &offset],
        )?;

        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            let done: i64 = r.get(4);
            let total: Option<i64> = r.get(5);
            let progress = total.filter(|&t| t > 0).map(|t| (done as f64 / t as f64) * 100.0);
            let log_val: Value = r.get(9);
            let last_log_line = log_val
                .as_array()
                .and_then(|arr| arr.last())
                .and_then(|v| v.as_str())
                .map(String::from);

            let kind: String = r.get(1);
            let (title, description) = describe_kind(&kind);
            out.push(AdminJobRow {
                id: r.get(0),
                kind,
                title,
                description,
                owner: r.get(2),
                state: r.get(3),
                progress,
                attempts: r.get(6),
                created: r.get(7),
                age: r.get(8),
                last_log_line,
            });
        }
        Ok(out)
    })?)
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct JobsOverview {
    pub queue_depth: i64,
    pub oldest_queued_age_secs: Option<i64>,
    pub failed_last_24h: i64,
}

pub fn get_jobs_overview(repo: &PostgresRepository) -> Result<JobsOverview, JobsError> {
    Ok(repo.with_client(|c| {
        let q_row = c.query_one(
            "SELECT COUNT(*)::bigint, \
                    EXTRACT(EPOCH FROM (NOW() - MIN(created_at)))::bigint \
             FROM jobs WHERE state = 'queued'",
            &[],
        )?;
        let queue_depth: i64 = q_row.get(0);
        let oldest_queued_age_secs: Option<i64> = q_row.get(1);

        let f_row = c.query_one(
            "SELECT COUNT(*)::bigint FROM jobs \
             WHERE state = 'failed' AND finished_at >= NOW() - INTERVAL '24 hours'",
            &[],
        )?;
        let failed_last_24h: i64 = f_row.get(0);

        Ok(JobsOverview {
            queue_depth,
            oldest_queued_age_secs,
            failed_last_24h,
        })
    })?)
}

#[derive(Debug, Clone)]
pub struct ClaimedJob {
    pub id: Uuid,
    pub kind: String,
    pub payload: Value,
    pub checkpoint: Option<Value>,
    pub attempts: i32,
}

/// Claims the oldest runnable job of a known kind, skipping kinds already at their cap.
pub fn claim_next(
    client: &mut Client,
    worker: &str,
    kinds: &'static [JobKind],
    cfg: &JobConfig,
) -> Result<Option<ClaimedJob>, JobsError> {
    if kinds.is_empty() {
        return Ok(None);
    }
    let mut tx = client.transaction()?;
    tx.query("SELECT pg_advisory_xact_lock($1)", &[&CLAIM_LOCK])?;

    let mut running: HashMap<String, i64> = HashMap::new();
    for row in tx.query("SELECT kind, COUNT(*) FROM jobs WHERE state = 'running' GROUP BY kind", &[])? {
        running.insert(row.get(0), row.get(1));
    }
    let known: Vec<String> = kinds.iter().map(|k| k.name.to_string()).collect();
    let capped: Vec<String> = kinds
        .iter()
        .filter(|k| running.get(k.name).copied().unwrap_or(0) >= k.max_concurrent as i64)
        .map(|k| k.name.to_string())
        .collect();

    let lock_secs = cfg.lock_secs as f64;
    let row = tx.query_opt(
        "UPDATE jobs SET state = 'running', locked_by = $1, \
                locked_until = NOW() + make_interval(secs => $2), \
                attempts = attempts + 1, started_at = COALESCE(started_at, NOW()) \
         WHERE id = ( \
             SELECT id FROM jobs WHERE state = 'queued' AND run_after <= NOW() \
               AND kind = ANY($3) AND NOT (kind = ANY($4)) \
             ORDER BY run_after, created_at FOR UPDATE SKIP LOCKED LIMIT 1) \
         RETURNING id, kind, payload, checkpoint, attempts",
        &[&worker, &lock_secs, &known, &capped],
    )?;
    let claimed = row.map(|r| ClaimedJob {
        id: r.get(0),
        kind: r.get(1),
        payload: r.get(2),
        checkpoint: r.get(3),
        attempts: r.get(4),
    });
    if let Some(job) = &claimed {
        if let Some(kind) = kinds.iter().find(|k| k.name == job.kind) {
            tx.execute("UPDATE jobs SET max_attempts = $2 WHERE id = $1", &[&job.id, &kind.max_attempts])?;
        }
    }
    tx.commit()?;
    Ok(claimed)
}

/// Returns running jobs whose lock has expired to the queue, or fails them when they are out of
/// attempts. One worker runs this every `recovery_secs`.
pub fn recover(client: &mut Client, cfg: &JobConfig) -> Result<u64, JobsError> {
    let backoff: Vec<i64> = cfg.backoff_secs.to_vec();
    Ok(client.execute(
        "UPDATE jobs SET \
           state = CASE WHEN cancel_requested THEN 'cancelled' \
                        WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END, \
           error = COALESCE(error, 'The worker stopped before the job finished'), \
           finished_at = CASE WHEN cancel_requested OR attempts >= max_attempts THEN NOW() END, \
           run_after = NOW() + make_interval(secs => ($1::bigint[])[LEAST(GREATEST(attempts, 1), 3)]), \
           locked_by = NULL, locked_until = NULL \
         WHERE state = 'running' AND locked_until < NOW()",
        &[&backoff],
    )?)
}

/// What a handler sees while it runs. It owns the worker's connection for the length of the job.
pub struct JobCtx {
    id: Uuid,
    worker: String,
    repo: PostgresRepository,
    client: RefCell<Client>,
    checkpoint: RefCell<Option<Value>>,
    lock_secs: f64,
    heartbeat: Duration,
    last_beat: Cell<Instant>,
    state: Option<crate::state::SharedState>,
}

impl JobCtx {
    /// The server's state, when the runner was given it.
    pub fn state(&self) -> Option<&crate::state::SharedState> {
        self.state.as_ref()
    }

    /// The id of the job this context runs.
    pub fn job_id(&self) -> Uuid {
        self.id
    }

    fn into_client(self) -> Client {
        self.client.into_inner()
    }

    /// The repository, for the data work the job does.
    pub fn repository(&self) -> &PostgresRepository {
        &self.repo
    }

    /// One write of the job's bookkeeping (lock, progress, checkpoint), committed without the disk wait. It is later than the batch it
    /// follows, and the log is written in order, so a checkpoint on the disk means its batch is too, and one that is lost takes
    /// nothing with it that the job cannot redo. If this waited for the disk, it would carry the batch's flush with it. The end of the
    /// job (`done`, `failed`) does wait. `SET LOCAL` keeps the setting to this transaction.
    fn write(&self, sql: &str, params: &[&(dyn postgres::types::ToSql + Sync)]) -> Result<(), JobError> {
        let mut client = self.client.borrow_mut();
        let mut tx = client.transaction()?;
        crate::pace::async_commit(&mut tx)?;
        tx.execute(sql, params)?;
        tx.commit()?;
        Ok(())
    }

    /// Renews the lock when it is due. Every context call does this.
    fn beat(&self) -> Result<(), JobError> {
        if self.last_beat.get().elapsed() < self.heartbeat {
            return Ok(());
        }
        self.write(
            "UPDATE jobs SET locked_until = NOW() + make_interval(secs => $3) WHERE id = $1 AND locked_by = $2",
            &[&self.id, &self.worker, &self.lock_secs],
        )?;
        self.last_beat.set(Instant::now());
        Ok(())
    }

    pub fn progress(&self, done: i64, total: i64) -> Result<(), JobError> {
        self.beat()?;
        self.write("UPDATE jobs SET progress_done = $2, progress_total = $3 WHERE id = $1", &[&self.id, &done, &total])?;
        Ok(())
    }

    /// Saves where the job is, so a later attempt resumes from here.
    pub fn checkpoint(&self, value: Value) -> Result<(), JobError> {
        check_clean(&value).map_err(JobError::Permanent)?;
        self.beat()?;
        self.write("UPDATE jobs SET checkpoint = $2 WHERE id = $1", &[&self.id, &value])?;
        *self.checkpoint.borrow_mut() = Some(value);
        Ok(())
    }

    pub fn load_checkpoint(&self) -> Option<Value> {
        self.checkpoint.borrow().clone()
    }

    /// True once a person has asked to cancel. Call it between batches.
    pub fn cancelled(&self) -> Result<bool, JobError> {
        self.beat()?;
        let row = self
            .client
            .borrow_mut()
            .query_one("SELECT cancel_requested FROM jobs WHERE id = $1", &[&self.id])?;
        Ok(row.get(0))
    }

    /// Appends a line to the job's log. The log keeps the last 200 lines.
    pub fn log(&self, line: &str) -> Result<(), JobError> {
        self.beat()?;
        let mut client = self.client.borrow_mut();
        let row = client.query_one("SELECT log FROM jobs WHERE id = $1", &[&self.id])?;
        let mut lines: Vec<Value> = row.get::<_, Value>(0).as_array().cloned().unwrap_or_default();
        lines.push(Value::String(line.to_string()));
        if lines.len() > LOG_LINES {
            lines.drain(..lines.len() - LOG_LINES);
        }
        client.execute("UPDATE jobs SET log = $2 WHERE id = $1", &[&self.id, &Value::Array(lines)])?;
        Ok(())
    }

    /// Checks a result before it is stored. A result with a secret-like key fails the job.
    pub fn result(&self, value: Value) -> Result<Value, JobError> {
        check_clean(&value).map_err(JobError::Permanent)?;
        Ok(value)
    }
}

/// How long a finished job is kept, and how long a failed one is.
const KEEP_FINISHED_DAYS: i32 = 30;
const KEEP_FAILED_DAYS: i32 = 90;
const PURGE_BATCH: i64 = 1000;

/// Deletes finished jobs older than 30 days and failed jobs older than 90. It runs on a schedule.
pub fn purge_jobs(ctx: &JobCtx, _payload: Value) -> Result<Value, JobError> {
    let repo = ctx.repository();
    let mut deleted: i64 = 0;
    loop {
        if ctx.cancelled()? {
            return Err(JobError::Cancelled);
        }
        let n = repo
            .with_client(move |c| {
                Ok(c.execute(
                    "DELETE FROM jobs WHERE id IN ( \
                       SELECT id FROM jobs \
                       WHERE (state IN ('done', 'cancelled') AND finished_at < NOW() - make_interval(days => $1)) \
                          OR (state = 'failed' AND finished_at < NOW() - make_interval(days => $2)) \
                       LIMIT $3)",
                    &[&KEEP_FINISHED_DAYS, &KEEP_FAILED_DAYS, &PURGE_BATCH],
                )?)
            })
            .map_err(|e| JobError::Retry(e.to_string()))? as i64;
        deleted += n;
        if n < PURGE_BATCH {
            break;
        }
    }
    ctx.result(serde_json::json!({ "deleted": deleted }))
}

/// Scans uploads. With `{ "ref_id": ... }` it scans that one. With no payload, which is how the schedule and every
/// upload start it, it scans every upload that waits. One job at a time does this, so a person's uploads never meet
/// the per-person limit on jobs.
pub fn scan_file(ctx: &JobCtx, payload: Value) -> Result<Value, JobError> {
    if let Some(raw) = payload.get("ref_id") {
        let ref_id = raw.as_str().and_then(|s| s.parse::<Uuid>().ok()).ok_or_else(|| JobError::Permanent("ref_id is not an id".to_string()))?;
        let state = crate::scan::scan_file(ctx.repository(), ref_id).map_err(JobError::Retry)?;
        return ctx.result(serde_json::json!({ "scan_state": state }));
    }
    let mut cancelled = false;
    let done = crate::scan::scan_pending(ctx.repository(), 1000, || {
        cancelled = ctx.cancelled().unwrap_or(false);
        cancelled
    })
    .map_err(JobError::Retry)?;
    if cancelled {
        return Err(JobError::Cancelled);
    }
    ctx.result(serde_json::json!({ "scanned": done }))
}

/// Deletes uploads no record took within a day, and the blobs nothing refers to. It runs on a schedule.
pub fn expire_trials(ctx: &JobCtx, _payload: Value) -> Result<Value, JobError> {
    let days = ctx.repository().setting_i64("preview.trial_days").map_err(|e| JobError::Retry(e.to_string()))?.filter(|d| *d > 0).unwrap_or(7);
    let gone = crate::service::trials::expire_with(ctx.repository(), days).map_err(JobError::Retry)?;
    ctx.result(serde_json::json!({ "destroyed": gone }))
}

pub fn purge_unattached_files(ctx: &JobCtx, _payload: Value) -> Result<Value, JobError> {
    let removed = crate::files::purge_unattached(ctx.repository(), crate::files::UNATTACHED_HOURS).map_err(JobError::Retry)?;
    ctx.result(serde_json::json!({ "deleted": removed }))
}

fn finish(client: &mut Client, job: &ClaimedJob, worker: &str, outcome: Result<Value, JobError>, cfg: &JobConfig) {
    let outcome = match outcome {
        Ok(value) => match check_clean(&value) {
            Ok(()) => Ok(value),
            Err(why) => Err(JobError::Permanent(why)),
        },
        Err(e) => Err(e),
    };
    let done = match outcome {
        Ok(value) => client.execute(
            "UPDATE jobs SET state = 'done', result = $3, finished_at = NOW(), locked_by = NULL, locked_until = NULL \
             WHERE id = $1 AND locked_by = $2",
            &[&job.id, &worker, &value],
        ),
        Err(JobError::Cancelled) => client.execute(
            "UPDATE jobs SET state = 'cancelled', finished_at = NOW(), locked_by = NULL, locked_until = NULL \
             WHERE id = $1 AND locked_by = $2",
            &[&job.id, &worker],
        ),
        Err(JobError::Permanent(why)) => client.execute(
            "UPDATE jobs SET state = 'failed', error = $3, finished_at = NOW(), locked_by = NULL, locked_until = NULL \
             WHERE id = $1 AND locked_by = $2",
            &[&job.id, &worker, &why],
        ),
        Err(JobError::Retry(why)) => {
            let backoff: Vec<i64> = cfg.backoff_secs.to_vec();
            client.execute(
                "UPDATE jobs SET error = $3, locked_by = NULL, locked_until = NULL, \
                   state = CASE WHEN cancel_requested THEN 'cancelled' \
                                WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END, \
                   finished_at = CASE WHEN cancel_requested OR attempts >= max_attempts THEN NOW() END, \
                   run_after = NOW() + make_interval(secs => ($4::bigint[])[LEAST(GREATEST(attempts, 1), 3)]) \
                 WHERE id = $1 AND locked_by = $2",
                &[&job.id, &worker, &why, &backoff],
            )
        }
    };
    if let Err(e) = done {
        eprintln!("Warning: could not record the outcome of job {}: {e}", job.id);
        return;
    }
    // A job that ended, done or failed, is told to the hook once. One still to retry is not.
    if let Some(hook) = &cfg.on_finish {
        if let Ok(Some(row)) = client.query_opt("SELECT state, created_by, result FROM jobs WHERE id = $1 AND state IN ('done', 'failed')", &[&job.id]) {
            let state: String = row.get(0);
            (hook.0)(&FinishedJob { id: job.id, kind: job.kind.clone(), created_by: row.get(1), failed: state == "failed", payload: job.payload.clone(), result: row.get(2) });
        }
    }
}

fn run_job(
    client: Client,
    repo: &PostgresRepository,
    kinds: &'static [JobKind],
    cfg: &JobConfig,
    worker: &str,
    job: ClaimedJob,
) -> Client {
    let Some(kind) = kinds.iter().find(|k| k.name == job.kind) else {
        return client;
    };
    let ctx = JobCtx {
        id: job.id,
        worker: worker.to_string(),
        repo: repo.clone(),
        client: RefCell::new(client),
        checkpoint: RefCell::new(job.checkpoint.clone()),
        lock_secs: cfg.lock_secs as f64,
        heartbeat: Duration::from_secs(cfg.heartbeat_secs),
        last_beat: Cell::new(Instant::now()),
        state: cfg.state.as_ref().map(|s| s.0.clone()),
    };
    let outcome = match catch_unwind(AssertUnwindSafe(|| (kind.run)(&ctx, job.payload.clone()))) {
        Ok(result) => result,
        Err(_) => Err(JobError::Retry("The handler panicked".to_string())),
    };
    let mut client = ctx.into_client();
    finish(&mut client, &job, worker, outcome, cfg);
    client
}

fn worker_loop(index: usize, repo: PostgresRepository, kinds: &'static [JobKind], cfg: JobConfig, stop: Arc<AtomicBool>) {
    let worker = format!("w{index}-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let mut client = match repo.dedicated_client() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("Warning: job worker {index} could not connect: {e}");
            return;
        }
    };
    let poll = Duration::from_millis(cfg.poll_ms);
    let mut next_recovery = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        // One worker runs the recovery pass.
        if index == 0 && Instant::now() >= next_recovery {
            if let Err(e) = recover(&mut client, &cfg) {
                eprintln!("Warning: job recovery failed: {e}");
            }
            next_recovery = Instant::now() + Duration::from_secs(cfg.recovery_secs);
        }
        match claim_next(&mut client, &worker, kinds, &cfg) {
            Ok(Some(job)) => client = run_job(client, &repo, kinds, &cfg, &worker, job),
            Ok(None) => std::thread::sleep(poll),
            Err(e) => {
                eprintln!("Warning: job claim failed: {e}");
                std::thread::sleep(poll);
            }
        }
    }
}

/// The worker threads. Dropping it, or calling `stop`, lets each worker finish its current
/// batch and then exit.
pub struct JobRunner {
    stop: Arc<AtomicBool>,
    threads: Vec<JoinHandle<()>>,
}

impl JobRunner {
    pub fn start(repo: &PostgresRepository, kinds: &'static [JobKind], cfg: JobConfig) -> Result<Self, JobsError> {
        let stop = Arc::new(AtomicBool::new(false));
        let mut threads = Vec::new();
        for index in 0..cfg.workers.max(1) {
            let (repo, cfg, stop) = (repo.clone(), cfg.clone(), stop.clone());
            let handle = std::thread::Builder::new()
                .name(format!("scaffoldry-job-worker-{index}"))
                .spawn(move || worker_loop(index, repo, kinds, cfg, stop))
                .map_err(|e| JobsError::Refused(format!("could not start a job worker: {e}")))?;
            threads.push(handle);
        }
        let (s_repo, s_cfg, s_stop) = (repo.clone(), cfg.clone(), stop.clone());
        let sched_handle = std::thread::Builder::new()
            .name("scaffoldry-job-scheduler".to_string())
            .spawn(move || {
                let mut client = match s_repo.dedicated_client() {
                    Ok(c) => c,
                    Err(e) => {
                        eprintln!("Warning: job scheduler could not connect: {e}");
                        return;
                    }
                };
                let poll = Duration::from_secs(s_cfg.scheduler_secs);
                while !s_stop.load(Ordering::SeqCst) {
                    let disabled: Vec<String> = s_repo
                        .get_platform_settings()
                        .ok()
                        .and_then(|s| s.get("jobs.schedules_disabled").cloned())
                        .and_then(|v| v.as_array().cloned())
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|x| x.as_str().map(String::from))
                                .collect()
                        })
                        .unwrap_or_default();

                    if let Err(e) = scheduler_tick_client(&mut client, &disabled) {
                        eprintln!("Warning: job scheduler tick failed: {e}");
                    }
                    let start = Instant::now();
                    while !s_stop.load(Ordering::SeqCst) && Instant::now().duration_since(start) < poll {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                }
            })
            .map_err(|e| JobsError::Refused(format!("could not start job scheduler: {e}")))?;
        threads.push(sched_handle);
        Ok(Self { stop, threads })
    }

    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        for handle in self.threads.drain(..) {
            let _ = handle.join();
        }
    }
}

impl Drop for JobRunner {
    fn drop(&mut self) {
        self.shutdown();
    }
}
