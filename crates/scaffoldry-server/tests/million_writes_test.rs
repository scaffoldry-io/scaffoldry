//! Bulk writes phases 1 and 3: measure how long every job that changes many rows takes at a million rows.
//!
//! Four tests, each marked `#[ignore]` because each loads 1,000,000 rows of thirty-two fields (five indexed). CI runs each in release
//! mode in a job of its own, for example `cargo test --release -- --ignored million_writes_convert --exact`. Each runs its
//! operations once, in order, on the same table, each started the way a person's action starts it, and waits for the job. Loading
//! the rows through the API takes about 15 minutes on a CI runner, so each test holds about ten minutes of work and its job fits
//! well inside its limit. A job that grows past about 37 minutes is split again, and its limit does not move.
//!
//! Everything goes through the API (bulk writes phase 3). The rows come from ten import files of 100,000 rows each, run by the job
//! runner. The label change, the retention policy and the settings are routes. No test writes a row of app data with SQL. The
//! database is read to check results, and the counters are read to count statements.
//! Two things are not a person's action, and each says so where it is: the job `purge_expired` is queued the way the scheduler
//! queues it, and the worker's connection is cut to stand in for a crash.
//!
//! `million_writes_convert` changes a field of rows that are already there:
//! 1. a text field becomes a number (`convert_field`), after its dry run (`convert_preview`)
//! 2. a convert job loses its worker after ten batches, the lock runs out, and a new runner must finish it with no row converted twice
//!
//! `million_writes_recalc` writes values again:
//! 1. a formula changes, so every row's value is written again (`recalc_field`), while a person updates one record 200 times
//! 2. a field becomes sortable, so its index is built (`build_index`)
//!
//! `million_writes_flags_import` flags and brings in rows:
//! 1. a dataset floor tags every row with a protected category (the label change route). The route queues `recompute_flags` and
//!    returns. Until the job has run, a read of any row says it is protected. The job then sets the flag of every row.
//! 2. 100,000 more rows are imported from a file (`import_run`)
//!
//! `million_writes_purge` destroys rows: a person trashes 200 records, one request each. A retention policy of another workspace,
//! with a maximum age of nought days, ages the 100,000 rows of an app in that workspace into trash, and the retention job then
//! destroys them (`purge_expired`).
//!
//! A conversion and a recalculation of a million rows run to the end. Before bulk writes phase 3 each was stopped after 150 s through the
//! cancel a person has, because each took over 20 minutes.
//!
//! Each prints the time, the rows a second, the batches and the cost in statements for each operation. Each asserts that every row
//! was written exactly once and that history, index rows and values match.
//!
//! Bulk writes phase 4 asserts the limits, next to each operation, once the report is printed (a limit that fails is printed as
//! `LIMIT FAILED`, and the test fails after the report). The limits do not move, and they hold on a CI runner:
//! - convert, recalc, index build or re-tag of 1,000,000 rows: under five minutes, and at least 3,500 rows a second
//! - import of 100,000 rows: under one minute
//! - one batch transaction: under one second (the slowest interval between two moves of a job's progress)
//! - a person's one PATCH while a bulk job runs: p95 at most 50 ms
//! - the retention job runs once, in every run, so its lock is never taken over
//!
//! Statements are counted from the database's own counters, because `pg_stat_statements` needs `shared_preload_libraries` and the
//! CI database does not load it. Each run reads `pg_stat_database` (transactions), `pg_stat_user_tables` (rows inserted, updated and
//! deleted, and scans started) and `pg_stat_wal`, before and after the job, once the counters settle.

mod common;
#[path = "common/million.rs"]
mod million;
#[path = "common/waits.rs"]
mod waits;

use axum::http::StatusCode;
use axum::Router;
use million::{db, db_url, manifest, send, OWNER, ROWS, WORKSPACE};
use scaffoldry_engine::{AppManifest, AppTable, FieldSpec, FieldType};
use scaffoldry_server::build_app_with_state;
use scaffoldry_server::jobs::{enqueue, get_job, JobConfig, JobRunner, JobState, JOB_KINDS};
use scaffoldry_server::service::identity::issue_test_token_and_user;
use scaffoldry_server::state::ServerState;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use uuid::Uuid;

const ADMIN: &str = "jordan.lee@state.edu";
/// Rows in one import file, rows imported by the loads test, and rows the retention job ages into trash: a tenth of the table each.
const IMPORT: i64 = ROWS / 10;
const AGED: i64 = ROWS / 10;
/// Records a person trashes one request at a time.
const TRASHED_BY_HAND: i64 = 200;
/// Rows of the second table, which the restart test converts.
const RESTART: i64 = 20_000;
/// `convert_field` reads 500 rows in each batch. The restart test stops it after ten.
const CONVERT_BATCH: i64 = 500;
const UPDATES: usize = 200;

// The limits approved on 2026-12-04 (docs/plans/bulk-writes.md, "The targets"). They hold on a CI runner, which is slower than a
// workstation, and they never move. A limit that fails with the right plan is not changed here: the numbers go to the owner of the plan.
/// Convert, recalculate, build an index or re-tag 1,000,000 rows: under five minutes, and at least this many rows a second.
const REWRITE_MAX: Duration = Duration::from_secs(300);
const REWRITE_MIN_ROWS_PER_SEC: f64 = 3_500.0;
/// Import 100,000 rows: under a minute.
const IMPORT_MAX: Duration = Duration::from_secs(60);
/// One batch transaction: under a second.
const BATCH_MAX: Duration = Duration::from_secs(1);
/// A person's single update while a bulk job runs: at most 50 ms at the 95th percentile.
const PERSON_P95_MAX: Duration = Duration::from_millis(50);

// ---------------------------------------------------------------------------------------------------------------------
// The counters
// ---------------------------------------------------------------------------------------------------------------------

/// What the database counted: transactions committed, scans started, the log written, and rows inserted, updated and
/// deleted in each table. The values are totals. `minus` makes a difference of two.
#[derive(Clone, Default, PartialEq)]
struct Stats {
    commits: i64,
    scans: i64,
    wal_records: i64,
    wal_bytes: i64,
    tuples: BTreeMap<String, (i64, i64, i64)>,
}

impl Stats {
    fn minus(&self, before: &Stats) -> Stats {
        let mut tuples = BTreeMap::new();
        for (name, (i, u, d)) in &self.tuples {
            let (bi, bu, bd) = before.tuples.get(name).copied().unwrap_or_default();
            if (i - bi, u - bu, d - bd) != (0, 0, 0) {
                tuples.insert(name.clone(), (i - bi, u - bu, d - bd));
            }
        }
        Stats { commits: self.commits - before.commits, scans: self.scans - before.scans, wal_records: self.wal_records - before.wal_records, wal_bytes: self.wal_bytes - before.wal_bytes, tuples }
    }
    fn table(&self, name: &str) -> (i64, i64, i64) {
        self.tuples.get(name).copied().unwrap_or_default()
    }
    /// Rows written in every table: inserted, updated or deleted.
    fn written(&self) -> i64 {
        self.tuples.values().map(|(i, u, d)| i + u + d).sum()
    }
    /// The same counters, ignoring the log and the commits that reading them adds.
    fn settled_with(&self, other: &Stats) -> bool {
        self.tuples == other.tuples && self.scans == other.scans
    }
}

fn read_stats() -> Stats {
    db(|c| {
        let commits: i64 = c.query_one("SELECT xact_commit FROM pg_stat_database WHERE datname = current_database()", &[]).unwrap().get(0);
        let (mut scans, mut tuples) = (0, BTreeMap::new());
        for r in c
            .query("SELECT relname::text, n_tup_ins, n_tup_upd, n_tup_del, seq_scan + COALESCE(idx_scan, 0) FROM pg_stat_user_tables", &[])
            .unwrap()
        {
            scans += r.get::<_, i64>(4);
            tuples.insert(r.get::<_, String>(0), (r.get::<_, i64>(1), r.get::<_, i64>(2), r.get::<_, i64>(3)));
        }
        let (wal_records, wal_bytes): (i64, i64) = c.query_one("SELECT wal_records, wal_bytes::bigint FROM pg_stat_wal", &[]).map(|r| (r.get(0), r.get(1))).unwrap();
        Stats { commits, scans, wal_records, wal_bytes, tuples }
    })
}

/// The counters once they stop moving. A connection hands its counts to the shared statistics when it is idle, at most once a
/// second and at the latest ten seconds after its last statement, so a read right after a job ends misses its last moments.
/// `patient` waits the ten seconds out. A read before a job, where the activity is a few statements, does not need to.
fn settled_stats(patient: bool) -> Stats {
    std::thread::sleep(Duration::from_millis(if patient { 11_000 } else { 2_500 }));
    let mut last = read_stats();
    for _ in 0..30 {
        std::thread::sleep(Duration::from_millis(1_200));
        let now = read_stats();
        if now.settled_with(&last) {
            return now;
        }
        last = now;
    }
    last
}

// ---------------------------------------------------------------------------------------------------------------------
// Watching a job
// ---------------------------------------------------------------------------------------------------------------------

/// What a watch saw of a job: when its progress moved, and how it ended.
struct Seen {
    /// The time between one change of progress and the next. The first is from the start of the watch.
    intervals: Vec<Duration>,
    state: String,
    attempts: i32,
    result: Option<Value>,
    /// Statements the watch itself ran, each a transaction and each at least one scan, taken off the counters.
    probes: i64,
    /// What the database's backends were doing while the job ran, sampled from outside (see `waits`).
    sampled: Option<waits::Sampled>,
}

struct Watch {
    done: Arc<AtomicBool>,
    handle: std::thread::JoinHandle<Seen>,
}

impl Watch {
    /// Polls the job every 100 ms. `progress` is a statement that returns how far a job with no progress of its own has got.
    fn start(job: Uuid, progress: Option<&'static str>) -> Watch {
        let (url, done) = (db_url(), Arc::new(AtomicBool::new(false)));
        let flag = done.clone();
        let handle = std::thread::spawn(move || {
            let mut c = postgres::Client::connect(&url, postgres::NoTls).expect("database");
            let mut seen = Seen { intervals: Vec::new(), state: String::new(), attempts: 0, result: None, probes: 0, sampled: None };
            let (mut last, mut at) = (None, Instant::now());
            loop {
                let row = c.query_one("SELECT state, progress_done, attempts, result FROM jobs WHERE id = $1", &[&job]).expect("the job");
                seen.probes += 1;
                let mut moved: i64 = row.get(1);
                if let Some(sql) = progress {
                    moved = c.query_one(sql, &[]).expect("progress").get(0);
                    seen.probes += 1;
                }
                if last.is_some_and(|l| l != moved) {
                    seen.intervals.push(at.elapsed());
                    at = Instant::now();
                }
                last = Some(moved);
                seen.state = row.get(0);
                seen.attempts = row.get(2);
                seen.result = row.get(3);
                if matches!(seen.state.as_str(), "done" | "failed" | "cancelled") {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            flag.store(true, Ordering::SeqCst);
            seen
        });
        Watch { done, handle }
    }
    fn finished(&self) -> bool {
        self.done.load(Ordering::SeqCst)
    }
    fn join(self) -> Seen {
        self.handle.join().expect("the watch")
    }
}

fn fast() -> JobConfig {
    // The production poll is 500 ms. A faster poll would put a worker's idle claims into the counts.
    JobConfig { workers: 2, poll_ms: 200, backoff_secs: [0, 0, 0], ..JobConfig::default() }
}

/// One row of the result table.
struct Op {
    name: String,
    rows: i64,
    total: Duration,
    /// The batches seen, the median of them and the slowest. A run with no progress of its own has none.
    batches: Option<usize>,
    median_batch: Option<Duration>,
    slowest_batch: Option<Duration>,
    /// How many of the batches took a second or more.
    over_second: Option<usize>,
    stats: Stats,
    attempts: Option<i32>,
}

fn median(d: &[Duration]) -> Option<Duration> {
    let mut d = d.to_vec();
    d.sort();
    d.get(d.len() / 2).copied()
}

/// The 95th percentile: the 19th of 20, the 190th of 200.
fn p95(d: &[Duration]) -> Duration {
    let mut d = d.to_vec();
    d.sort();
    d[(d.len() * 95).div_ceil(100) - 1]
}

fn ms(d: Duration) -> String {
    format!("{:.1} ms", d.as_secs_f64() * 1000.0)
}

fn secs(d: Duration) -> String {
    format!("{:.1} s", d.as_secs_f64())
}

fn minutes(d: Duration) -> String {
    format!("{:.0} min", d.as_secs_f64() / 60.0)
}

/// A limit that failed, said at once and kept: the test goes on to print its report, then fails (`print_report`). A limit is a hard
/// assertion, and the numbers of the run are what an engineer needs when one fails.
fn limit(broken: &mut Vec<String>, ok: bool, what: impl FnOnce() -> String) {
    if !ok {
        let what = what();
        println!("million_writes: LIMIT FAILED: {what}");
        broken.push(what);
    }
}

/// One batch transaction is under a second: the slowest interval between two moves of the job's progress.
fn limit_batches(broken: &mut Vec<String>, op: &Op) {
    let Some(slowest) = op.slowest_batch else {
        return limit(broken, false, || format!("{}: the job reported no batches, so its batch time cannot be held to a limit", op.name));
    };
    limit(broken, slowest < BATCH_MAX, || format!("{}: the slowest batch took {}, the limit is {} ({} batches of 1 s or more)", op.name, ms(slowest), ms(BATCH_MAX), op.over_second.unwrap_or(0)));
}

/// A job that rewrites a million rows: under five minutes, at least 3,500 rows a second, every batch under a second.
fn limit_rewrite(broken: &mut Vec<String>, op: &Op) {
    let rate = op.rows as f64 / op.total.as_secs_f64();
    limit(broken, op.total < REWRITE_MAX, || format!("{}: {} rows took {}, the limit is {}", op.name, op.rows, secs(op.total), secs(REWRITE_MAX)));
    limit(broken, rate >= REWRITE_MIN_ROWS_PER_SEC, || format!("{}: {rate:.0} rows a second, the limit is {REWRITE_MIN_ROWS_PER_SEC:.0}", op.name));
    limit_batches(broken, op);
}

// ---------------------------------------------------------------------------------------------------------------------
// The app
// ---------------------------------------------------------------------------------------------------------------------

struct World {
    app: Router,
    state: Arc<ServerState>,
    slug: String,
    token: String,
    admin: String,
    /// The approved definition, which each change edits and proposes.
    live: AppManifest,
    started: Instant,
    ops: Vec<Op>,
    notes: Vec<String>,
    /// The limits that failed. `print_report` fails the test with them once the report is out.
    broken: Vec<String>,
    _db: common::TestDb,
}

fn text_field(name: &str) -> FieldSpec {
    FieldSpec::simple(name, name, FieldType::Text, false, false)
}

/// The shared thirty fields, a numeric `code` kept as text, a formula `calc` over `amount`, and a second table for the restart test.
fn writes_manifest(slug: &str) -> AppManifest {
    let mut m = manifest(slug);
    let mut calc = FieldSpec::simple("calc", "calc", FieldType::Formula, false, false);
    calc.formula_expression = Some("{amount} * 2".to_string());
    m.tables[0].fields.push(text_field("code"));
    m.tables[0].fields.push(calc);
    m.tables.push(AppTable {
        retired_fields: Vec::new(),
        key: None,
        unit_field: None,
        unit_required: false,
        audience: Vec::new(),
        id: "t2".to_string(),
        name: "Restart".to_string(),
        slug: "restart".to_string(),
        description: None,
        icon: None,
        fields: vec![text_field("code")],
        primary_field: None,
        sample_records: vec![],
        coordinates: None,
        sealed: false,
        row_place: Default::default(),
    });
    m
}

/// The columns of a file for `t1`: the shared thirty fields but the formula, and a numeric `code` kept as text.
fn t1_columns() -> Vec<String> {
    let mut c: Vec<String> = ["title", "amount", "bucket", "status", "due", "note", "code"].iter().map(|s| s.to_string()).collect();
    c.extend((1..=24).map(|i| format!("f{i:02}")));
    c
}

/// A file of the rows `first..=last` of `t1`, with the values the SQL seed of `million_rows` gave: `amount` is the row number,
/// `status` s1..s5 in turn, `bucket` the row number modulo 1,000, `note` is `zebrafish` for one row in 100,000.
fn t1_csv(first: i64, last: i64) -> String {
    let mut csv = t1_columns().join(",");
    csv.push('\n');
    for g in first..=last {
        let d = g % 3650;
        csv.push_str(&format!(
            "title-{g},{g},{},s{},{}-{:02}-{:02}T00:00:00Z,{},{g}",
            g % 1000,
            (g % 5) + 1,
            2026 + d / 336,
            1 + (d % 336) / 28,
            1 + d % 28,
            if g % 100_000 == 42 { "zebrafish" } else { "standard" }
        ));
        for i in 1..=24 {
            csv.push_str(&format!(",value-{}", (g * i) % 9973));
        }
        csv.push('\n');
    }
    csv
}

/// A new app with the fixture of `million_rows`, a numeric text `code`, a `calc` that holds what its formula writes now, and a
/// second table of `RESTART` rows. Every row comes through the import routes, as a person would bring them in.
async fn world() -> World {
    let started = Instant::now();
    let db_guard = common::TestDb::new();
    let files = std::env::temp_dir().join(format!("scaffoldry-million-writes-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&files).unwrap();
    std::env::set_var("SCAFFOLDRY_FILES_DIR", &files);
    let state = Arc::new(ServerState::new().expect("state"));
    state.seed_demo().expect("seed");
    let slug = format!("writes-{}", &Uuid::new_v4().to_string()[..8]);
    let live = writes_manifest(&slug);
    let w = World {
        app: build_app_with_state(state.clone()).expect("router"),
        state,
        slug: slug.clone(),
        token: issue_test_token_and_user(OWNER),
        admin: issue_test_token_and_user(ADMIN),
        live: live.clone(),
        started,
        ops: Vec::new(),
        notes: Vec::new(),
        broken: Vec::new(),
        _db: db_guard,
    };
    let (s, body) = send(&w.app, "POST", &format!("/api/v1/workspaces/{WORKSPACE}/apps"), &w.token, Some(serde_json::to_value(&live).unwrap())).await;
    assert_eq!(s, StatusCode::CREATED, "{body}");
    // The limits of an import are settings, and an administrator raises them. A file of 100,000 rows is about 30 MB. Ten of them are the table.
    for (key, value) in [("import.max_rows", json!(ROWS)), ("import.max_mb", json!(200))] {
        let (s, body) = send(&w.app, "PUT", &format!("/api/v1/settings/{key}"), &w.admin, Some(value)).await;
        assert_eq!(s, StatusCode::OK, "{key}: {body}");
    }
    let seeding = Instant::now();
    // The app was made with its indexes empty and queued the jobs that build them. They run over no rows, and the imports then keep the indexes.
    w.fill(&slug, "t1", None).await;
    for part in 0..ROWS / IMPORT {
        let done = Instant::now();
        w.fill(&slug, "t1", Some(t1_csv(part * IMPORT + 1, (part + 1) * IMPORT))).await;
        println!("million_writes: import file {} of {}: {IMPORT} rows in {:?}", part + 1, ROWS / IMPORT, done.elapsed());
    }
    let seeded = seeding.elapsed();
    let second = Instant::now();
    let mut csv = String::from("code\n");
    for g in 1..=RESTART {
        csv.push_str(&format!("{g}\n"));
    }
    w.fill(&slug, "t2", Some(csv)).await;
    db(|c| {
        c.batch_execute("VACUUM ANALYZE dataset_records").unwrap();
        c.batch_execute("VACUUM ANALYZE record_index").unwrap();
        c.batch_execute("CHECKPOINT").unwrap();
    });
    println!("million_writes: loaded {ROWS} rows of 32 fields (5 indexed) through the import routes in {seeded:?}, and {RESTART} rows of a second table in {:?}", second.elapsed());
    assert_eq!(w.live_rows(), ROWS);
    w
}

impl World {
    /// Brings rows in through the routes: the upload, then the run. Returns the job that writes them.
    async fn queue_import(&self, slug: &str, table: &str, csv: String) -> Uuid {
        let columns: Vec<String> = csv.lines().next().unwrap().split(',').map(str::to_string).collect();
        let req = axum::http::Request::post(format!("/api/v1/apps/{slug}/imports"))
            .header(axum::http::header::AUTHORIZATION, format!("Bearer {}", self.token))
            .header(axum::http::header::CONTENT_LENGTH, csv.len().to_string())
            .header("x-file-name", "million.csv")
            .body(axum::body::Body::from(csv))
            .unwrap();
        let resp = tower::ServiceExt::oneshot(self.app.clone(), req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        let bytes = http_body_util::BodyExt::collect(resp.into_body()).await.unwrap().to_bytes();
        let import_id = serde_json::from_slice::<Value>(&bytes).unwrap()["import_id"].as_str().unwrap().to_string();
        let mapping: serde_json::Map<String, Value> = columns.iter().map(|f| (f.clone(), json!(f))).collect();
        let (s, v) = send(&self.app, "POST", &format!("/api/v1/apps/{slug}/imports/{import_id}/run"), &self.token, Some(json!({ "target_table": table, "fields": mapping }))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        v["job_id"].as_str().unwrap().parse().unwrap()
    }

    /// Runs the queued jobs of an app on a runner of its own until none is left, after an import of `csv` when there is one.
    async fn fill(&self, slug: &str, table: &str, csv: Option<String>) {
        let job = match csv {
            Some(csv) => Some(self.queue_import(slug, table, csv).await),
            None => None,
        };
        let runner = JobRunner::start(&self.state.repository, JOB_KINDS, JobConfig { state: Some(JobState(self.state.clone())), ..fast() }).expect("the runner");
        let started = Instant::now();
        loop {
            let s = slug.to_string();
            let open: i64 = db(move |c| c.query_one("SELECT count(*) FROM jobs WHERE state IN ('queued', 'running') AND payload->>'app_slug' = $1", &[&s]).unwrap().get(0));
            if open == 0 {
                break;
            }
            assert!(started.elapsed() < Duration::from_secs(1800), "the jobs of {slug} did not finish");
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        runner.stop();
        if let Some(job) = job {
            let job = get_job(&self.state.repository, job).unwrap().expect("the import job");
            assert_eq!(job.state, "done", "{:?}", job.error);
        }
    }

    /// The id of the row of `t1` whose `amount` is `n`, read through the index that the import kept.
    fn id_of(&self, n: i64) -> String {
        let slug = self.slug.clone();
        db(move |c| c.query_one("SELECT record_id FROM record_index WHERE app_slug = $1 AND field = 'amount' AND num = $2", &[&slug, &(n as f64)]).expect("the row").get(0))
    }

    /// Where a row falls among the live rows of `t1`, in the order the jobs read them: 1 is the first.
    fn rank_of(&self, id: &str) -> i64 {
        let (slug, id) = (self.slug.clone(), id.to_string());
        db(move |c| {
            c.query_one(
                "SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND deleted_at IS NULL \
                 AND (created_at, id) <= (SELECT created_at, id FROM dataset_records WHERE id = $2)",
                &[&slug, &id],
            )
            .unwrap()
            .get(0)
        })
    }

    async fn tool(&self, token: &str, name: &str, args: Value) -> Value {
        let payload = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } });
        send(&self.app, "POST", "/api/v1/mcp", token, Some(payload)).await.1["result"].clone()
    }

    /// Proposes the live definition as edited and approves it, as a person does. Returns how long the approval took: it only
    /// queues jobs.
    async fn approve(&mut self, edit: impl FnOnce(&mut AppManifest), summary: &str) -> Duration {
        edit(&mut self.live);
        let args = json!({ "workspace_id": WORKSPACE, "manifest": serde_json::to_value(&self.live).unwrap(), "summary": summary });
        let proposed = self.tool(&self.token, "propose_app_change", args).await;
        assert_ne!(proposed["isError"], true, "{proposed}");
        let p = &proposed["structuredContent"];
        let started = Instant::now();
        let decided = self.tool(&self.token, "decide_proposal", json!({ "proposal_id": p["proposal_id"], "decision": "approve", "rationale": "ok", "digest": p["digest"] })).await;
        let took = started.elapsed();
        assert_ne!(decided["isError"], true, "{decided}");
        assert_ne!(decided["structuredContent"]["status"], "Approving", "the approval waits for a snapshot: {decided}");
        println!("million_writes: the approval of '{summary}' returned in {}", ms(took));
        took
    }

    fn count(&self, sql: &'static str) -> i64 {
        let slug = self.slug.clone();
        db(move |c| c.query_one(sql, &[&slug]).unwrap().get(0))
    }

    fn live_rows(&self) -> i64 {
        self.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND deleted_at IS NULL")
    }

    fn job_of(&self, kind: &str, table: &str) -> Uuid {
        let (slug, kind, table) = (self.slug.clone(), kind.to_string(), table.to_string());
        db(move |c| {
            c.query_one("SELECT id FROM jobs WHERE kind = $1 AND payload->>'app_slug' = $2 AND payload->>'table_id' = $3 ORDER BY created_at DESC LIMIT 1", &[&kind, &slug, &table])
                .expect("the job was queued")
                .get(0)
        })
    }

    /// The dry run of changing a field to a number, the way a person asks for it.
    async fn preview(&mut self, table: &str, rows: i64) {
        let (s, v) = send(&self.app, "POST", &format!("/api/v1/apps/{}/fields/convert-preview", self.slug), &self.token, Some(json!({ "table_id": table, "field": "code", "to_type": "Number" }))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        let job: Uuid = v["job_id"].as_str().unwrap().parse().unwrap();
        let (op, seen) = self.just_run(&format!("convert_preview of {table} (reads every row, writes none)"), rows, job, None).await;
        assert_eq!(seen.result.as_ref().unwrap()["blanks"], 0, "every code is a number");
        assert_eq!(seen.result.as_ref().unwrap()["converts"], rows);
        assert_eq!(op.stats.table("dataset_records"), (0, 0, 0), "a preview writes no row");
        self.ops.push(op);
    }

    /// Runs a queued job on a runner of its own, and reports it. The counters are read before the runner starts and again once
    /// the job has ended and they settle. `during` runs while the job does.
    async fn run<F, Fut>(&self, name: &str, rows: i64, job: Uuid, progress: Option<&'static str>, during: F) -> (Op, Seen)
    where
        F: FnOnce(Arc<AtomicBool>) -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        let before = settled_stats(false);
        let sampler = waits::Sampler::start(&db_url());
        let started = Instant::now();
        let runner = JobRunner::start(&self.state.repository, JOB_KINDS, JobConfig { state: Some(JobState(self.state.clone())), ..fast() }).expect("the runner");
        let watch = Watch::start(job, progress);
        let finished = watch.done.clone();
        during(finished.clone()).await;
        while !watch.finished() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let total = started.elapsed();
        runner.stop();
        let sampled = sampler.finish();
        let mut seen = watch.join();
        let mut stats = settled_stats(true).minus(&before);
        // The watch's own statements are transactions and scans too.
        stats.commits -= seen.probes + sampled.queries;
        seen.sampled = Some(sampled);
        stats.scans -= seen.probes;
        assert_eq!(seen.state, "done", "{name}: {:?}", get_job(&self.state.repository, job).unwrap().map(|j| j.error));
        // Without its first interval, which holds the start of the job: its claim, and what it reads or plans before its first batch.
        let batches: Vec<Duration> = seen.intervals.iter().skip(1).copied().collect();
        let mut op = Op {
            name: name.to_string(),
            rows,
            total,
            batches: Some(seen.intervals.len()),
            median_batch: median(&batches),
            slowest_batch: batches.iter().max().copied(),
            over_second: Some(batches.iter().filter(|b| **b >= Duration::from_secs(1)).count()),
            stats,
            attempts: Some(seen.attempts),
        };
        // A job that walks the table in two ranges has two pages in flight, so the time between two moves of its progress is not the
        // time of a page. It reports the time of each page's transaction, from its first statement to its commit, and the test reads that.
        if let Some(result) = seen.result.as_ref().filter(|r| r.get("slowest_batch_ms").is_some()) {
            // The time between two moves of the progress is printed too, so the reader sees both.
            println!(
                "million_writes: {name}: the slowest time between two moves of the progress was {}, with the job's own saves; the slowest page's transaction is the limit",
                op.slowest_batch.map(ms).unwrap_or_default()
            );
            op.batches = result["batches"].as_u64().map(|n| n as usize);
            op.median_batch = None;
            op.slowest_batch = result["slowest_batch_ms"].as_f64().map(|m| Duration::from_secs_f64(m / 1000.0));
            op.over_second = result["batches_over_one_second"].as_u64().map(|n| n as usize);
        }
        // The batches the job counted, when it counts them. A run that has no progress a poll can see (the aging pages of the retention job) moves no
        // interval, and that line used to say it made no batches.
        println!("million_writes: {}: {} for {rows} rows, {} batches, {} attempt(s)", op.name, secs(total), op.batches.unwrap_or(seen.intervals.len()), seen.attempts);
        (op, seen)
    }

    async fn just_run(&self, name: &str, rows: i64, job: Uuid, progress: Option<&'static str>) -> (Op, Seen) {
        self.run(name, rows, job, progress, |_| async {}).await
    }

    /// The rows of table `t1` that `which` selects whose index row for `field` is missing, or holds something other than the data.
    /// `which`: `Some(false)` the first `ROWS` rows, `Some(true)` the rows of the second import (their `amount` is above `ROWS`), `None` both.
    fn index_misses(&self, field: &'static str, column: &'static str, expr: &'static str, which: Option<bool>) -> i64 {
        let slug = self.slug.clone();
        db(move |c| {
            let sql = format!(
                "SELECT count(*) FROM dataset_records d WHERE d.app_slug = $1 AND d.table_id = 't1' AND d.deleted_at IS NULL \
                 AND ($3::bool IS NULL OR ((d.data->>'amount')::float8 > {ROWS}) = $3) \
                 AND NOT EXISTS (SELECT 1 FROM record_index i WHERE i.record_id = d.id AND i.field = $2 AND i.{column} IS NOT DISTINCT FROM ({expr}))"
            );
            c.query_one(&sql, &[&slug, &field, &which]).unwrap().get(0)
        })
    }
}

/// The index of each field the app declares, and what its values are in the data.
const INDEXED: [(&str, &str, &str); 5] = [
    ("amount", "num", "(d.data->>'amount')::float8"),
    ("status", "txt", "lower(d.data->>'status')"),
    ("bucket", "num", "(d.data->>'bucket')::float8"),
    ("due", "ts", "(d.data->>'due')::timestamptz"),
    ("title", "txt", "lower(d.data->>'title')"),
];
/// The field that the first test makes sortable.
const MADE_SORTABLE: (&str, &str, &str) = ("f01", "txt", "lower(d.data->>'f01')");

/// A table that has been written has been through its vacuum. Without this it grows by every rewrite, and a runner's disk is not
/// made for that. It runs between the operations and is in no time.
fn vacuum() {
    db(|c| {
        c.batch_execute("VACUUM ANALYZE dataset_records").unwrap();
        c.batch_execute("CHECKPOINT").unwrap();
    });
}

fn print_report(test: &str, w: &World, extra: &[String]) {
    println!("\n{test}: {ROWS} rows, 32 fields, 5 indexed. One run of each. The limits of bulk writes phase 4 are asserted once this report is out.");
    println!("| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Batches of 1 s or more | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |");
    println!("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for o in &w.ops {
        let per = |n: i64| format!("{:.2}", n as f64 / o.rows as f64);
        println!(
            "| {} | {} | {} | {:.0} | {} | {} | {} | {} | {} | {} | {} | {:.0} |",
            o.name,
            o.rows,
            secs(o.total),
            o.rows as f64 / o.total.as_secs_f64(),
            o.batches.map_or("n/a".to_string(), |b| b.to_string()),
            o.median_batch.map_or("n/a".to_string(), ms),
            o.slowest_batch.map_or("n/a".to_string(), ms),
            o.over_second.map_or("n/a".to_string(), |n| n.to_string()),
            per(o.stats.commits),
            per(o.stats.scans),
            per(o.stats.written()),
            o.stats.wal_bytes as f64 / o.rows as f64
        );
    }
    println!("\n{test}: rows inserted, updated and deleted, by table, over each run");
    println!("| Operation | dataset_records (ins / upd / del) | record_history | record_index | jobs | other tables |");
    println!("| --- | --- | --- | --- | --- | --- |");
    for o in &w.ops {
        let t = |name: &str| {
            let (i, u, d) = o.stats.table(name);
            format!("{i} / {u} / {d}")
        };
        let other: i64 = o.stats.tuples.iter().filter(|(n, _)| !["dataset_records", "record_history", "record_index", "jobs"].contains(&n.as_str())).map(|(_, (i, u, d))| i + u + d).sum();
        println!("| {} | {} | {} | {} | {} | {} |", o.name, t("dataset_records"), t("record_history"), t("record_index"), t("jobs"), other);
    }
    println!();
    for line in extra {
        println!("{line}");
    }
    for n in &w.notes {
        println!("{test}: {n}");
    }
    println!("{test}: the whole test took {}\n", secs(w.started.elapsed()));
    assert!(w.broken.is_empty(), "{} limit(s) failed:\n{}", w.broken.len(), w.broken.join("\n"));
}

// ---------------------------------------------------------------------------------------------------------------------
// Rewriting rows that are there
// ---------------------------------------------------------------------------------------------------------------------

#[tokio::test]
#[ignore = "seeds 1,000,000 rows, converts a field of every row, and converts a second table across a restart. CI runs it in release mode: cargo test --release -- --ignored million_writes_convert --exact"]
async fn million_writes_convert() {
    let mut w = world().await;
    let slug = w.slug.clone();
    let mut extra: Vec<String> = Vec::new();

    // 1. A text field becomes a number. A person looks first: the dry run reads every value and counts what would blank.
    w.preview("t1", ROWS).await;
    w.approve(|m| m.tables[0].fields.iter_mut().find(|f| f.name == "code").unwrap().field_type = FieldType::Number, "code is a number").await;
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND jsonb_typeof(data->'code') = 'number'"), 0, "the approval writes no value");
    let job = w.job_of("convert_field", "t1");
    let (op, seen) = w.just_run("convert_field: text to number", ROWS, job, None).await;
    job_waits(&seen, "million_writes_convert", "convert_field");
    let done = op.rows;
    let batch = seen.result.as_ref().map(|r| r["batch_id"].as_str().unwrap().to_string());
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert!(done > 0, "the job passed some rows");
    assert_eq!(op.stats.table("dataset_records").1, done, "every row it passed is updated exactly once");
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND jsonb_typeof(data->'code') = 'number'"), done, "every row it passed holds a number, and no other does");
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND version = 2"), done, "every row it passed is at version 2, so none was written twice");
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND version NOT IN (1, 2)"), 0);
    assert_eq!(
        w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND jsonb_typeof(data->'code') = 'number' AND (data->>'code')::float8 IS DISTINCT FROM (data->>'amount')::float8"),
        0,
        "every number is the text it was"
    );
    let batch: Uuid = batch.expect("the job names its batch when it ends").parse().unwrap();
    let (history, distinct): (i64, i64) = {
        let s = slug.clone();
        db(move |c| c.query_one("SELECT count(*), count(DISTINCT record_id) FROM record_history WHERE app_slug = $1 AND batch_id = $2", &[&s, &batch]).map(|r| (r.get(0), r.get(1))).unwrap())
    };
    assert_eq!((history, distinct), (done, done), "history holds one entry for each converted row, in the job's batch");
    // The limit: a million rows in under five minutes, at 3,500 rows a second or more, in batches of under a second.
    limit_rewrite(&mut w.broken, &op);
    w.ops.push(op);

    // 2. A conversion stops after ten batches and starts again. It converts a second table, so the test fits its hour.
    w.preview("t2", RESTART).await;
    w.approve(|m| m.tables[1].fields.iter_mut().find(|f| f.name == "code").unwrap().field_type = FieldType::Number, "second table code is a number").await;
    let job = w.job_of("convert_field", "t2");
    // The lock is short, so the test waits for it to run out as a restart does, and writes nothing to the jobs table itself.
    let short = JobConfig { lock_secs: 3, heartbeat_secs: 1, recovery_secs: 1, state: Some(JobState(w.state.clone())), ..fast() };
    let first_runner = JobRunner::start(&w.state.repository, JOB_KINDS, short).expect("the runner");
    let started = Instant::now();
    let stopped_at = loop {
        let done: i64 = db(move |c| c.query_one("SELECT progress_done FROM jobs WHERE id = $1", &[&job]).unwrap().get(0));
        if done >= 10 * CONVERT_BATCH {
            break done;
        }
        assert!(started.elapsed() < Duration::from_secs(600), "the job never reached ten batches");
        std::thread::sleep(Duration::from_millis(2));
    };
    // The worker is killed the way a crash kills it: its connection to the database ends, in the middle of the next batch.
    let killed: i64 = db(|c| {
        c.query_one(
            "SELECT count(*) FILTER (WHERE pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() \
             AND query ~ '^(UPDATE jobs SET (checkpoint|progress_done|locked_until)|SELECT cancel_requested FROM jobs)'",
            &[],
        )
        .unwrap()
        .get(0)
    });
    assert_eq!(killed, 1, "one worker holds the job");
    first_runner.stop();
    let (converted_at_stop, checkpoint_at_stop): (i64, Option<Value>) = {
        let s = slug.clone();
        db(move |c| {
            let n: i64 = c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't2' AND jsonb_typeof(data->'code') = 'number'", &[&s]).unwrap().get(0);
            let cp: Option<Value> = c.query_one("SELECT checkpoint FROM jobs WHERE id = $1", &[&job]).unwrap().get(0);
            (n, cp)
        })
    };
    assert!((10 * CONVERT_BATCH..RESTART).contains(&converted_at_stop), "the job stopped part of the way: {converted_at_stop} of {RESTART}");
    let state_at_stop: String = db(move |c| c.query_one("SELECT state FROM jobs WHERE id = $1", &[&job]).unwrap().get(0));
    assert_eq!(state_at_stop, "running", "a job whose worker died is still marked running until its lock runs out");
    // The lock runs out on its own, three seconds after the last heartbeat. A new server starts its runner, finds the job once it has, and resumes it.
    let (op, seen) = w.just_run("convert_field of the second table, after a restart (the lock ran out first, 3 s at most)", RESTART - converted_at_stop, job, None).await;
    job_waits(&seen, "million_writes_convert", "convert_field after a restart");
    assert_eq!(seen.attempts, 2, "the job ran again");
    let batch = seen.result.as_ref().unwrap()["batch_id"].as_str().unwrap().parse::<Uuid>().unwrap();
    let (rows, history, distinct): (i64, i64, i64) = {
        let s = slug.clone();
        db(move |c| {
            let n: i64 = c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't2' AND jsonb_typeof(data->'code') = 'number'", &[&s]).unwrap().get(0);
            let h = c.query_one("SELECT count(*), count(DISTINCT record_id) FROM record_history WHERE app_slug = $1 AND batch_id = $2", &[&s, &batch]).unwrap();
            (n, h.get(0), h.get(1))
        })
    };
    assert_eq!(rows, RESTART, "every row is a number");
    assert_eq!((history, distinct), (RESTART, RESTART), "history holds one entry for each row, and no row twice");
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't2' AND version <> 2"), 0, "every row is at version 2, so none was written twice");
    extra.push(format!(
        "million_writes_convert: restart: the worker was killed with {converted_at_stop} of {RESTART} rows converted (progress {stopped_at}, checkpoint {}). The second attempt converted the other {} and finished. History holds {history} entries for {distinct} rows, so no row was converted twice.",
        checkpoint_at_stop.map(|c| c.to_string()).unwrap_or_default(),
        RESTART - converted_at_stop
    ));
    // The limit on a batch holds across a restart too.
    limit_batches(&mut w.broken, &op);
    w.ops.push(op);

    print_report("million_writes_convert", &w, &extra);
}

/// The waits of a job's run, printed before its limits are asserted. They change nothing and are not a limit.
fn job_waits(seen: &Seen, test: &str, title: &str) {
    let sampled = seen.sampled.as_ref().expect("the sampler ran");
    println!("\n{test}: diagnostics of {title}. Samples of pg_stat_activity every 10 ms on a connection of its own. They change nothing and are not a limit.");
    sampled.overall(title);
    sampled.job_transactions(title, BATCH_MAX);
}

#[tokio::test]
#[ignore = "seeds 1,000,000 rows, recalculates a formula while a person updates one record, and builds an index. CI runs it in release mode: cargo test --release -- --ignored million_writes_recalc --exact"]
async fn million_writes_recalc() {
    let mut w = world().await;
    let slug = w.slug.clone();
    let mut extra: Vec<String> = Vec::new();

    // 1. A formula changes. A person updates one record 200 times alone, and then 200 times while the job writes the rows.
    w.approve(|m| m.tables[0].fields.iter_mut().find(|f| f.name == "calc").unwrap().formula_expression = Some("{amount} * 3".to_string()), "triple").await;
    let job = w.job_of("recalc_field", "t1");
    let person_row = ROWS / 2;
    let row_id = w.id_of(person_row);
    let person_rank = w.rank_of(&row_id);
    let mut version: i64 = {
        let (s, id) = (slug.clone(), row_id.clone());
        db(move |c| c.query_one("SELECT version::bigint FROM dataset_records WHERE app_slug = $1 AND id = $2", &[&s, &id]).unwrap().get(0))
    };
    // An update replaces the record's data, so the person sends all of it, as the grid does, with the one value changed.
    let mut person: Value = {
        let (s, id) = (slug.clone(), row_id.clone());
        db(move |c| c.query_one("SELECT data FROM dataset_records WHERE app_slug = $1 AND id = $2", &[&s, &id]).unwrap().get(0))
    };
    // The data an import stores holds the table and the formula's value. The grid sends the fields of the table, and the server works the formula out.
    for key in ["table_id", "_table_id", "calc"] {
        person.as_object_mut().unwrap().remove(key);
    }
    let mut bump = 0i64;
    let base = format!("/api/v1/apps/{slug}/tables/t1/records/{row_id}");
    let update = |person: &mut Value, bump: &mut i64, version: &mut i64| {
        *bump += 1;
        person["amount"] = json!(6_000_000 + *bump);
        let body = json!({ "data": person.clone(), "version": *version });
        *version += 1;
        body
    };
    let mut alone: Vec<Duration> = Vec::new();
    let alone_before = settled_stats(false);
    for _ in 0..UPDATES {
        let body = update(&mut person, &mut bump, &mut version);
        let started = Instant::now();
        let (s, v) = send(&w.app, "PATCH", &base, &w.token, Some(body)).await;
        alone.push(started.elapsed());
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let alone_stats = settled_stats(true).minus(&alone_before);
    assert_eq!(alone_stats.table("dataset_records").1, UPDATES as i64, "one update of one record writes one row of the table");
    // Spread across the time the job takes: one update in about 1.2 s for as long as the job runs, and at least 200 in all, so the
    // 95th percentile is taken over the whole job and not over its first minutes.
    let pace = Duration::from_millis(1_200);
    let mut during: Vec<(Duration, bool, Instant)> = Vec::new();
    let (app, token) = (w.app.clone(), w.token.clone());
    let (op, seen) = w
        .run("recalc_field: formula rewritten", ROWS, job, None, |finished| {
            let (during, person, bump, version) = (&mut during, &mut person, &mut bump, &mut version);
            let base = base.clone();
            async move {
                let mut n = 0;
                loop {
                    let running = !finished.load(Ordering::SeqCst);
                    if !running && n >= UPDATES {
                        break;
                    }
                    n += 1;
                    let body = update(person, bump, version);
                    let started = Instant::now();
                    let (s, v) = send(&app, "PATCH", &base, &token, Some(body)).await;
                    during.push((started.elapsed(), running, started));
                    assert_eq!(s, StatusCode::OK, "{v}");
                    if running {
                        tokio::time::sleep(pace).await;
                    }
                }
            }
        })
        .await;
    // The report of what the database waited on comes out first, whether the limits hold or not.
    {
        let sampled = seen.sampled.as_ref().expect("the sampler ran");
        let patches: Vec<(Instant, Duration)> = during.iter().filter(|(_, running, _)| *running).map(|(d, _, at)| (*at, *d)).collect();
        println!("\nmillion_writes_recalc: diagnostics. Samples of pg_stat_activity every 10 ms on a connection of its own. They change nothing and are not a limit.");
        sampled.overall("million_writes_recalc");
        sampled.patches("million_writes_recalc", &patches, PERSON_P95_MAX);
        sampled.job_transactions("million_writes_recalc", BATCH_MAX);
    }
    let done = op.rows;
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert!(done > 0, "the job passed some rows");
    // The person had already written one row, and the job leaves a row that is right as it is. The window holds all of the person's writes.
    let passed_person_row = i64::from(person_rank <= done);
    assert_eq!(op.stats.table("dataset_records").1 - during.len() as i64, done - passed_person_row, "the job writes each row it passed exactly once, but the one the person had written");
    assert_eq!(
        w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND (data->>'calc')::float8 IS DISTINCT FROM (data->>'amount')::float8 * 3"),
        ROWS - done - (1 - passed_person_row),
        "every row it passed holds the new formula's value, and the rows it did not reach hold the old"
    );
    let all: Vec<Duration> = during.iter().map(|(d, _, _)| *d).collect();
    let live: Vec<Duration> = during.iter().filter(|(_, running, _)| *running).map(|(d, _, _)| *d).collect();
    assert!(!live.is_empty(), "at least one update ran while the job did");
    // The limits: a million rows in under five minutes at 3,500 rows a second or more, in batches of under a second, and a person's
    // update stays inside 50 ms at the 95th percentile while the job runs.
    limit_rewrite(&mut w.broken, &op);
    let during_p95 = p95(&live);
    limit(&mut w.broken, during_p95 <= PERSON_P95_MAX, || {
        format!("a person's update while recalc_field ran: p95 {}, the limit is {} ({} updates while the job ran)", ms(during_p95), ms(PERSON_P95_MAX), live.len())
    });
    w.ops.push(op);

    // 2. A field becomes sortable. Its index is built from the data.
    w.approve(|m| m.tables[0].fields.iter_mut().find(|f| f.name == "f01").unwrap().indexed = true, "sort by f01").await;
    let job = w.job_of("build_index", "t1");
    let (op, seen) = w.just_run("build_index: one field, every row", ROWS, job, None).await;
    job_waits(&seen, "million_writes_recalc", "build_index");
    assert_eq!(seen.result.as_ref().unwrap()["records"], ROWS);
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert_eq!(op.stats.table("record_index").0, ROWS, "one index row for each row");
    assert_eq!(w.count("SELECT count(*) FROM record_index WHERE app_slug = $1 AND field = 'f01'"), ROWS);
    assert_eq!(w.count("SELECT count(*) FROM index_status WHERE app_slug = $1 AND field = 'f01' AND state = 'ready'"), 1);
    limit_rewrite(&mut w.broken, &op);
    w.ops.push(op);
    // After every write above, each row's index rows hold what its data holds.
    for (field, column, expr) in INDEXED.into_iter().chain([MADE_SORTABLE]) {
        assert_eq!(w.index_misses(field, column, expr, None), 0, "every row has an index row for {field} that holds its value");
    }

    // The person's updates.
    extra.push("million_writes_recalc: one person updating one record, each a PATCH through the API, before and during the recalculation:".to_string());
    extra.push("| When | Updates | Median | p95 | Slowest |".to_string());
    extra.push("| --- | --- | --- | --- | --- |".to_string());
    for (when, d) in [("alone, before the job", &alone), ("while the job ran", &live), ("all of the second run, after the job too", &all)] {
        extra.push(format!("| {when} | {} | {} | {} | {} |", d.len(), ms(median(d).unwrap()), ms(p95(d)), ms(*d.iter().max().unwrap())));
    }
    print_report("million_writes_recalc", &w, &extra);
}


// ---------------------------------------------------------------------------------------------------------------------
// Flagging, bringing in and destroying rows
// ---------------------------------------------------------------------------------------------------------------------

#[tokio::test]
#[ignore = "seeds 1,000,000 rows, flags every row, and imports 100,000 more. CI runs it in release mode: cargo test --release -- --ignored million_writes_flags_import --exact"]
async fn million_writes_flags_import() {
    let mut w = world().await;
    let slug = w.slug.clone();
    let mut extra: Vec<String> = Vec::new();
    let flagged = |w: &World| w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND is_ferpa_sensitive");

    // 1. A dataset floor tags every row with a protected category. The route marks the table and queues the job `recompute_flags`,
    // and returns. Until the job has run, a read of a row says it is protected. The job then sets the flag of every row.
    let (s, body) = send(&w.app, "PUT", "/api/v1/settings/sensitivity.categories", &w.admin, Some(json!([{ "id": "phi", "name": "PHI", "protected": true, "detectors": [] }]))).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let (s, listed) = send(&w.app, "GET", "/api/v1/data/datasets", &w.admin, None).await;
    assert_eq!(s, StatusCode::OK, "{listed}");
    let dataset = listed["datasets"].as_array().unwrap().iter().find(|d| d["app_slug"] == json!(slug) && d["table_id"] == json!("t1")).expect("a dataset for the table")["id"].as_str().unwrap().to_string();
    assert_eq!(flagged(&w), 0);
    let before = settled_stats(false);
    let started = Instant::now();
    let (s, v) = send(&w.app, "PUT", &format!("/api/v1/admin/datasets/{dataset}/label-floor"), &w.admin, Some(json!({ "floor": ["phi"], "reason": "Health data is held here" }))).await;
    let route = started.elapsed();
    assert_eq!(s, StatusCode::OK, "{v}");
    let stats = settled_stats(true).minus(&before);
    println!("million_writes: the label-floor route: {} for a table of {ROWS} rows", ms(route));
    assert_eq!(stats.table("dataset_records"), (0, 0, 0), "the route writes no row of the table");
    assert_eq!(flagged(&w), 0, "no stored flag has changed yet");
    let stale: (i64, i64) = {
        let s = slug.clone();
        db(move |c| c.query_one("SELECT wanted, done FROM flag_status WHERE app_slug = $1 AND table_id = 't1'", &[&s]).map(|r| (r.get(0), r.get(1))).unwrap())
    };
    assert_eq!(stale, (1, 0), "the table is marked as behind");
    // A read says the row is protected, though its stored flag is still false. This is the table's own overlay, checked on a row the job has not reached.
    let last = w.id_of(ROWS);
    let (s, one) = send(&w.app, "GET", &format!("/api/v1/apps/{slug}/records/{last}"), &w.token, None).await;
    assert_eq!(s, StatusCode::OK, "{one}");
    assert_eq!(one["is_ferpa_sensitive"], true, "a row of a table that is behind reads as protected");
    extra.push(format!(
        "million_writes_flags_import: the label-floor route returned in {} for a table of {ROWS} rows and wrote no row. It queued one job. A read of a row before the job ran said the row was protected.",
        ms(route)
    ));
    let job = w.job_of("recompute_flags", "t1");
    let (op, seen) = w.just_run("recompute_flags: raise the flag on every row", ROWS, job, None).await;
    {
        let sampled = seen.sampled.as_ref().expect("the sampler ran");
        println!("\nmillion_writes_flags_import: diagnostics. Samples of pg_stat_activity every 10 ms on a connection of its own. They change nothing and are not a limit.");
        sampled.overall("recompute_flags");
        sampled.job_transactions("recompute_flags", BATCH_MAX);
    }
    assert_eq!(seen.result.as_ref().unwrap()["raised"], ROWS, "every row is raised once");
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert_eq!(op.stats.table("dataset_records").1, ROWS, "every row is updated exactly once");
    assert_eq!(flagged(&w), ROWS, "every row is flagged");
    let stale: (i64, i64) = {
        let s = slug.clone();
        db(move |c| c.query_one("SELECT wanted, done FROM flag_status WHERE app_slug = $1 AND table_id = 't1'", &[&s]).map(|r| (r.get(0), r.get(1))).unwrap())
    };
    assert_eq!(stale, (1, 1), "the table is no longer behind");
    limit_rewrite(&mut w.broken, &op);
    w.ops.push(op);
    vacuum();

    // 2. 100,000 rows are imported from a file.
    let job = w.queue_import(&slug, "t1", t1_csv(ROWS + 1, ROWS + IMPORT)).await;
    let (op, seen) = w.just_run("import_run: 100,000 rows from a file", IMPORT, job, None).await;
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert_eq!(seen.result.as_ref().unwrap()["created_count"], IMPORT, "{:?}", seen.result);
    assert_eq!(op.stats.table("dataset_records").0, IMPORT, "one row inserted for each row of the file");
    assert_eq!(w.live_rows(), ROWS + IMPORT);
    let (history, distinct): (i64, i64) = {
        let s = slug.clone();
        db(move |c| c.query_one("SELECT count(*), count(DISTINCT record_id) FROM record_history WHERE app_slug = $1 AND table_id = 't1' AND actor = $2 AND action = 'create'", &[&s, &OWNER]).map(|r| (r.get(0), r.get(1))).unwrap())
    };
    assert_eq!((history, distinct), (ROWS + IMPORT, ROWS + IMPORT), "history holds one create for each imported row, in the ten files and in this one");
    // What a read sees of an imported row: its index rows, and the value of the formula.
    let mut missing_index = 0;
    for (field, column, expr) in INDEXED {
        let n = w.index_misses(field, column, expr, Some(true));
        println!("million_writes: imported rows with no matching index row for {field}: {n} of {IMPORT}");
        missing_index += n;
    }
    let no_calc = w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND (data->>'amount')::float8 > 1000000 AND data->'calc' IS NULL");
    println!("million_writes: imported rows with no value in the formula field: {no_calc} of {IMPORT}");
    assert_eq!(missing_index, 0, "every imported row has an index row for each of the five indexed fields, holding its value");
    assert_eq!(no_calc, 0, "every imported row holds the value of the formula field");
    // The limits: 100,000 rows in under a minute, in batches of under a second.
    limit(&mut w.broken, op.total < IMPORT_MAX, || format!("{}: {IMPORT} rows took {}, the limit is {}", op.name, secs(op.total), secs(IMPORT_MAX)));
    limit_batches(&mut w.broken, &op);
    w.ops.push(op);

    print_report("million_writes_flags_import", &w, &extra);
}

#[tokio::test]
#[ignore = "seeds 1,000,000 rows, trashes 200 by hand, and ages and destroys 100,000 rows of another workspace. CI runs it in release mode: cargo test --release -- --ignored million_writes_purge --exact"]
async fn million_writes_purge() {
    let mut w = world().await;
    let slug = w.slug.clone();
    let mut extra: Vec<String> = Vec::new();

    // 1. A person trashes records one request at a time. A retention policy of another workspace then ages 100,000 rows of an app
    // there into trash, and the retention job destroys them. The app has its own workspace because a maximum age of nought days
    // expires every row in the scope of the policy, and the table of a million rows must not be in it.
    let hand: Vec<String> = (1..=TRASHED_BY_HAND).map(|n| w.id_of(n)).collect();
    let mut each: Vec<Duration> = Vec::with_capacity(TRASHED_BY_HAND as usize);
    let (before, started) = (settled_stats(false), Instant::now());
    for (n, id) in hand.iter().enumerate() {
        let t = Instant::now();
        let (s, v) = send(&w.app, "DELETE", &format!("/api/v1/apps/{slug}/tables/t1/records/{id}"), &w.token, None).await;
        each.push(t.elapsed());
        assert!(s.is_success(), "{n}: {s} {v}");
    }
    let total = started.elapsed();
    let stats = settled_stats(true).minus(&before);
    assert_eq!(stats.table("dataset_records").1, TRASHED_BY_HAND, "every record is trashed exactly once");
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND deleted_at IS NOT NULL"), TRASHED_BY_HAND);
    extra.push(format!(
        "million_writes_purge: DELETE route: {TRASHED_BY_HAND} records trashed one request each in {} (median {}, p95 {}, slowest {}). At that speed {AGED} records take {}. Each request ran {:.0} transactions and {:.0} scans.",
        secs(total),
        ms(median(&each).unwrap()),
        ms(p95(&each)),
        ms(*each.iter().max().unwrap()),
        minutes(Duration::from_secs_f64(total.as_secs_f64() * AGED as f64 / TRASHED_BY_HAND as f64)),
        stats.commits as f64 / TRASHED_BY_HAND as f64,
        stats.scans as f64 / TRASHED_BY_HAND as f64
    ));
    // The workspace and the app of the rows that expire, made through the routes. Its rows come in as a file, as the others did.
    let (s, made) = send(&w.app, "POST", "/api/v1/workspaces", &w.admin, Some(json!({ "name": "Retention at scale", "code": "RETN" }))).await;
    assert_eq!(s, StatusCode::CREATED, "{made}");
    let aged_workspace = made["id"].as_str().expect("a workspace id").to_string();
    let (s, body) = send(&w.app, "POST", &format!("/api/v1/workspaces/{aged_workspace}/collaborators"), &w.admin, Some(json!({ "eppn": OWNER, "role": "owner" }))).await;
    assert!(s.is_success(), "{body}");
    let aged_slug = format!("aged-{}", &Uuid::new_v4().to_string()[..8]);
    let mut aged_app = manifest(&aged_slug);
    aged_app.workspace_id = Some(aged_workspace.clone());
    aged_app.tables[0].fields.push(text_field("code"));
    let (s, body) = send(&w.app, "POST", &format!("/api/v1/workspaces/{aged_workspace}/apps"), &w.token, Some(serde_json::to_value(&aged_app).unwrap())).await;
    assert_eq!(s, StatusCode::CREATED, "{body}");
    w.fill(&aged_slug, "t1", None).await;
    let filling = Instant::now();
    w.fill(&aged_slug, "t1", Some(t1_csv(1, AGED))).await;
    println!("million_writes: the app of the retention policy: {AGED} rows through the import routes in {:?}", filling.elapsed());
    db(|c| {
        c.batch_execute("VACUUM ANALYZE dataset_records").unwrap();
        c.batch_execute("CHECKPOINT").unwrap();
    });
    let aged_live = |_: &World| {
        let s = aged_slug.clone();
        db(move |c| c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND deleted_at IS NULL", &[&s]).unwrap().get::<_, i64>(0))
    };
    assert_eq!(aged_live(&w), AGED);
    // Every row is older than nought days, so a policy of that age expires every row of its workspace and no other.
    let (s, p) = send(
        &w.app,
        "POST",
        "/api/v1/admin/retention/policies",
        &w.admin,
        Some(json!({
            "name": "Million writes", "scope_kind": "workspace", "workspace_id": aged_workspace, "keep_trash_days": 0, "keep_retired_days": 365,
            "max_record_age_days": 0, "on_expiry": "trash", "basis": "A test of purging at scale", "reason": "A test of purging at scale"
        })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{p}");
    // The scheduler queues `purge_expired` once a day and no route does, so the test queues it the way the scheduler does.
    let aged_trashed = |_: &World| {
        let s = aged_slug.clone();
        db(move |c| c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND deleted_at IS NOT NULL", &[&s]).unwrap().get::<_, i64>(0))
    };
    let job = enqueue(&w.state.repository, "purge_expired", json!({}), "scheduler@scaffoldry.internal", None).expect("queued");
    let (op, _) = w.just_run("purge_expired, first run: ages 100,000 rows into trash, at most 100 to a transaction", AGED, job, Some("SELECT count(*) FROM purge_pending WHERE done")).await;
    assert_eq!(op.attempts, Some(1), "the retention job ran once: its lock is renewed after every page of rows it ages, so no second worker takes it over");
    // The pages are sized by time and hold at most 100 rows, so there are at least 1,000 of them.
    assert!(op.batches >= Some((AGED / scaffoldry_server::purge::AGE_BATCH) as usize), "the report counts every page that aged the rows: {:?}", op.batches);
    limit_batches(&mut w.broken, &op);
    assert_eq!(aged_trashed(&w), AGED, "the aged rows are in trash");
    assert_eq!(aged_live(&w), 0, "and none is live");
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND deleted_at IS NOT NULL"), TRASHED_BY_HAND, "the policy of the other workspace left the 200 trashed by hand where they were");
    assert_eq!(op.stats.table("dataset_records").1, AGED, "every aged row is trashed exactly once");
    assert_eq!(op.stats.table("record_history").0, AGED, "one history entry for each");
    w.ops.push(op);
    let destroyed_history: i64 = {
        let s = aged_slug.clone();
        db(move |c| c.query_one("SELECT count(*) FROM record_history WHERE app_slug = $1 AND record_id IN (SELECT id FROM dataset_records WHERE app_slug = $1 AND deleted_at IS NOT NULL)", &[&s]).unwrap().get(0))
    };
    let job = enqueue(&w.state.repository, "purge_expired", json!({}), "scheduler@scaffoldry.internal", None).expect("queued");
    let (op, _) = w.just_run("purge_expired, second run: destroys 100,000 trashed rows", AGED, job, Some("SELECT count(*) FROM purge_pending WHERE done")).await;
    assert_eq!(op.attempts, Some(1), "the second run ran once");
    limit_batches(&mut w.broken, &op);
    assert_eq!(op.stats.table("dataset_records").2, AGED, "every trashed row is deleted exactly once");
    assert_eq!(aged_trashed(&w), 0, "nothing is left in trash");
    assert_eq!(w.live_rows(), ROWS - TRASHED_BY_HAND, "the million table lost only the 200 a person trashed");
    assert_eq!(op.stats.table("record_history").2, destroyed_history, "the history of the destroyed rows went with them, and no other");
    let aged_slug_c = aged_slug.clone();
    let certified: i64 = db(move |c| c.query_one("SELECT (counts->>'records')::bigint FROM purge_certificates WHERE app_slug = $1 ORDER BY run_at DESC LIMIT 1", &[&aged_slug_c]).unwrap().get(0));
    assert_eq!(certified, AGED, "the certificate counts them");
    w.ops.push(op);

    // What is left of the seeded rows has the index rows it had.
    for (field, column, expr) in INDEXED {
        assert_eq!(w.index_misses(field, column, expr, Some(false)), 0, "every seeded row has an index row for {field} that holds its value");
    }
    print_report("million_writes_purge", &w, &extra);
}

