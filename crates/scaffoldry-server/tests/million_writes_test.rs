//! Bulk writes phase 1: measure how long every job that changes many rows takes at a million rows.
//!
//! Two tests, each marked `#[ignore]` because each seeds 1,000,000 rows of thirty-two fields (five indexed). CI runs each in release
//! mode in a job of its own: `cargo test --release -- --ignored million_writes_rewrite --exact`, and the same for
//! `million_writes_loads`. Each runs its operations once, in order, on the same table, each started the way a person's action
//! starts it, and waits for the job.
//!
//! `million_writes_rewrite` changes rows that are already there:
//! 1. a text field becomes a number (`convert_field`), after its dry run (`convert_preview`)
//! 2. a formula changes, so every row's value is written again (`recalc_field`), while a person updates one record 200 times
//! 3. a field becomes sortable, so its index is built (`build_index`)
//! 4. a convert job is stopped after ten batches, started again, and must finish with no row converted twice
//!
//! `million_writes_loads` flags, brings in and destroys rows:
//! 1. a dataset floor tags every row with a protected category (the label change route), and the job `recompute_flags` raises the flag again
//! 2. 100,000 rows are imported from a file (`import_run`)
//! 3. a person trashes 200 records, one request each, and the retention job ages 100,000 more into trash and then destroys them (`purge_expired`)
//!
//! A conversion and a recalculation of a million rows take about 223 s each since bulk writes phase 2 (about 42 and 24 minutes before). Each of the
//! two is still stopped after `BOX` through the cancel a person has, so the CI job stays short. The rows it passed are checked in full, and
//! the time for a million rows is worked out from its speed. A run that is faster than that finishes the job, and the same checks hold.
//!
//! Each prints the time, the rows a second, the batches and the cost in statements for each operation. Each asserts that every row
//! was written exactly once and that history, index rows and values match. No timing is asserted: this phase reports. A defect that
//! the checks find is printed as a `DEFECT` line, and the phase that fixes it turns the line into an assertion. The import defect is an assertion now (bulk writes phase 2). The retention defect is still a line.
//!
//! Statements are counted from the database's own counters, because `pg_stat_statements` needs `shared_preload_libraries` and the
//! CI database does not load it. Each run reads `pg_stat_database` (transactions), `pg_stat_user_tables` (rows inserted, updated and
//! deleted, and scans started) and `pg_stat_wal`, before and after the job, once the counters settle.

mod common;
#[path = "common/million.rs"]
mod million;

use axum::http::StatusCode;
use axum::Router;
use million::{db, db_url, manifest, seed_with, send, OWNER, ROWS, WORKSPACE};
use scaffoldry_engine::{AppManifest, AppTable, FieldSpec, FieldType};
use scaffoldry_server::build_app_with_state;
use scaffoldry_server::jobs::{cancel_job, enqueue, get_job, JobConfig, JobRunner, JobState, JOB_KINDS};
use scaffoldry_server::purge::Policy;
use scaffoldry_server::service::identity::issue_test_token_and_user;
use scaffoldry_server::state::ServerState;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use uuid::Uuid;

const ADMIN: &str = "jordan.lee@state.edu";
/// Rows imported, and rows the retention job ages into trash: a tenth of the table each.
const IMPORT: i64 = ROWS / 10;
const AGED: i64 = ROWS / 10;
/// Records a person trashes one request at a time.
const TRASHED_BY_HAND: i64 = 200;
/// Rows of the second table, which the restart test converts.
const RESTART: i64 = 20_000;
/// `convert_field` reads 500 rows in each batch. The restart test stops it after ten.
const CONVERT_BATCH: i64 = 500;
const UPDATES: usize = 200;
/// How long a conversion or a recalculation of a million rows runs before it is cancelled.
const BOX: Duration = Duration::from_secs(150);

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
    /// How far the job had got when it ended.
    progress: i64,
    /// Statements the watch itself ran, each a transaction and each at least one scan, taken off the counters.
    probes: i64,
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
            let mut seen = Seen { intervals: Vec::new(), state: String::new(), attempts: 0, result: None, progress: 0, probes: 0 };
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
                seen.progress = moved;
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

/// A new app with the fixture of `million_rows`, a numeric text `code`, a `calc` that holds what its formula writes now, and a
/// second table of `RESTART` rows.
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
        _db: db_guard,
    };
    let (s, body) = send(&w.app, "POST", &format!("/api/v1/workspaces/{WORKSPACE}/apps"), &w.token, Some(serde_json::to_value(&live).unwrap())).await;
    assert_eq!(s, StatusCode::CREATED, "{body}");
    let seeded = seed_with(&slug, "'code', g::text, 'calc', g * 2");
    let (s, restart) = (slug.clone(), RESTART);
    let second = Instant::now();
    db(move |c| {
        c.execute(
            "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, table_id, created_at) \
             SELECT 'rec-' || $1::text || '-t2-' || lpad(g::text, 8, '0'), $1::text, jsonb_build_object('_table_id', 't2', 'code', g::text), '{}'::jsonb, false, 't2', \
                    TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * interval '1 millisecond' \
             FROM generate_series(1, $2::bigint) AS g",
            &[&s, &restart],
        )
        .expect("second table");
        // The app was made with its indexes empty and queued the jobs that build them. The seed stands in for them.
        c.execute("UPDATE index_status SET state = 'ready' WHERE app_slug = $1", &[&s]).unwrap();
        c.execute("DELETE FROM jobs WHERE payload->>'app_slug' = $1", &[&s]).unwrap();
        c.batch_execute("VACUUM ANALYZE dataset_records").unwrap();
        c.batch_execute("CHECKPOINT").unwrap();
    });
    println!("million_writes: seeded {ROWS} rows of 32 fields (5 indexed) in {seeded:?}, and {RESTART} rows of a second table in {:?}", second.elapsed());
    assert_eq!(w.live_rows(), ROWS);
    w
}

impl World {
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
    /// the job has ended and they settle. `during` runs while the job does. With `boxed`, a job still running after that long is
    /// cancelled, as a person cancels one, and what it did is reported as it stands. `rows` is then the rows it passed.
    async fn run<F, Fut>(&self, name: &str, rows: i64, job: Uuid, progress: Option<&'static str>, boxed: Option<Duration>, during: F) -> (Op, Seen)
    where
        F: FnOnce(Arc<AtomicBool>) -> Fut,
        Fut: std::future::Future<Output = ()>,
    {
        let before = settled_stats(false);
        let started = Instant::now();
        let runner = JobRunner::start(&self.state.repository, JOB_KINDS, JobConfig { state: Some(JobState(self.state.clone())), ..fast() }).expect("the runner");
        let watch = Watch::start(job, progress);
        let finished = watch.done.clone();
        let cancel = boxed.map(|limit| {
            let (repo, finished) = (self.state.repository.clone(), finished.clone());
            std::thread::spawn(move || {
                while !finished.load(Ordering::SeqCst) {
                    if started.elapsed() >= limit {
                        cancel_job(&repo, job).expect("a cancel");
                        return true;
                    }
                    std::thread::sleep(Duration::from_millis(100));
                }
                false
            })
        });
        during(finished.clone()).await;
        while !watch.finished() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let total = started.elapsed();
        let cancelled = cancel.is_some_and(|h| h.join().unwrap());
        runner.stop();
        let seen = watch.join();
        let mut stats = settled_stats(true).minus(&before);
        // The watch's own statements are transactions and scans too.
        stats.commits -= seen.probes;
        stats.scans -= seen.probes;
        let ended = if cancelled { "cancelled" } else { "done" };
        assert_eq!(seen.state, ended, "{name}: {:?}", get_job(&self.state.repository, job).unwrap().map(|j| j.error));
        // Without its first interval, which holds the start of the job: its claim, and what it reads or plans before its first batch.
        let batches: Vec<Duration> = seen.intervals.iter().skip(1).copied().collect();
        let rows = if cancelled { seen.progress } else { rows };
        let name = if cancelled { format!("{name} (cancelled after {})", secs(total)) } else { name.to_string() };
        let op = Op {
            name,
            rows,
            total,
            batches: Some(seen.intervals.len()),
            median_batch: median(&batches),
            slowest_batch: batches.iter().max().copied(),
            stats,
            attempts: Some(seen.attempts),
        };
        println!("million_writes: {}: {} for {rows} rows, {} batches, {} attempt(s)", op.name, secs(total), seen.intervals.len(), seen.attempts);
        (op, seen)
    }

    async fn just_run(&self, name: &str, rows: i64, job: Uuid, progress: Option<&'static str>) -> (Op, Seen) {
        self.run(name, rows, job, progress, None, |_| async {}).await
    }

    /// The rows of table `t1` that `which` selects whose index row for `field` is missing, or holds something other than the data.
    /// `which`: `Some(false)` the rows the table was seeded with, `Some(true)` the rows an import made, `None` both.
    fn index_misses(&self, field: &'static str, column: &'static str, expr: &'static str, which: Option<bool>) -> i64 {
        let slug = self.slug.clone();
        db(move |c| {
            let sql = format!(
                "SELECT count(*) FROM dataset_records d WHERE d.app_slug = $1 AND d.table_id = 't1' AND d.deleted_at IS NULL \
                 AND ($3::bool IS NULL OR (d.created_by IS NOT NULL) = $3) \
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
    println!("\n{test}: {ROWS} rows, 32 fields, 5 indexed. One run of each. No timing is limited in this phase.");
    println!("| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |");
    println!("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for o in &w.ops {
        let per = |n: i64| format!("{:.2}", n as f64 / o.rows as f64);
        println!(
            "| {} | {} | {} | {:.0} | {} | {} | {} | {} | {} | {} | {:.0} |",
            o.name,
            o.rows,
            secs(o.total),
            o.rows as f64 / o.total.as_secs_f64(),
            o.batches.map_or("n/a".to_string(), |b| b.to_string()),
            o.median_batch.map_or("n/a".to_string(), ms),
            o.slowest_batch.map_or("n/a".to_string(), ms),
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
}

/// Time for the whole table, at the speed a stopped job had.
fn projection(o: &Op) -> String {
    let all = Duration::from_secs_f64(o.total.as_secs_f64() * ROWS as f64 / o.rows as f64);
    format!("{}: {} of {ROWS} rows in {}, which is {:.0} rows a second, so {ROWS} rows take about {} ({})", o.name, o.rows, secs(o.total), o.rows as f64 / o.total.as_secs_f64(), minutes(all), secs(all))
}

// ---------------------------------------------------------------------------------------------------------------------
// Rewriting rows that are there
// ---------------------------------------------------------------------------------------------------------------------

#[tokio::test]
#[ignore = "seeds 1,000,000 rows and rewrites them. CI runs it in release mode: cargo test --release -- --ignored million_writes_rewrite --exact"]
async fn million_writes_rewrite() {
    let mut w = world().await;
    let slug = w.slug.clone();
    let mut extra: Vec<String> = Vec::new();

    // 1. A text field becomes a number. A person looks first: the dry run reads every value and counts what would blank.
    w.preview("t1", ROWS).await;
    w.approve(|m| m.tables[0].fields.iter_mut().find(|f| f.name == "code").unwrap().field_type = FieldType::Number, "code is a number").await;
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND jsonb_typeof(data->'code') = 'number'"), 0, "the approval writes no value");
    let job = w.job_of("convert_field", "t1");
    let (op, seen) = w.run("convert_field: text to number", ROWS, job, None, Some(BOX), |_| async {}).await;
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
    // The job names its batch when it ends. A cancelled one does not, so the batch is found by the history it wrote.
    let batch: Uuid = match batch {
        Some(b) => b.parse().unwrap(),
        None => {
            let s = slug.clone();
            db(move |c| c.query_one("SELECT batch_id FROM record_history WHERE app_slug = $1 AND table_id = 't1' ORDER BY id LIMIT 1", &[&s]).unwrap().get(0))
        }
    };
    let (history, distinct): (i64, i64) = {
        let s = slug.clone();
        db(move |c| c.query_one("SELECT count(*), count(DISTINCT record_id) FROM record_history WHERE app_slug = $1 AND batch_id = $2", &[&s, &batch]).map(|r| (r.get(0), r.get(1))).unwrap())
    };
    assert_eq!((history, distinct), (done, done), "history holds one entry for each converted row, in the job's batch");
    if done < ROWS {
        extra.push(projection(&op));
    }
    w.ops.push(op);

    // 2. A formula changes. A person updates one record 200 times alone, and then 200 times while the job writes the rows.
    w.approve(|m| m.tables[0].fields.iter_mut().find(|f| f.name == "calc").unwrap().formula_expression = Some("{amount} * 3".to_string()), "triple").await;
    let job = w.job_of("recalc_field", "t1");
    let person_row = ROWS / 2;
    let row_id = format!("rec-{slug}-{person_row:08}");
    let mut version: i64 = {
        let (s, id) = (slug.clone(), row_id.clone());
        db(move |c| c.query_one("SELECT version::bigint FROM dataset_records WHERE app_slug = $1 AND id = $2", &[&s, &id]).unwrap().get(0))
    };
    // An update replaces the record's data, so the person sends all of it, as the grid does, with the one value changed.
    let mut person: Value = {
        let (s, id) = (slug.clone(), row_id.clone());
        db(move |c| c.query_one("SELECT data FROM dataset_records WHERE app_slug = $1 AND id = $2", &[&s, &id]).unwrap().get(0))
    };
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
    // Spread across the time the job is given.
    let pace = (BOX / UPDATES as u32).max(Duration::from_millis(50));
    let mut during: Vec<(Duration, bool)> = Vec::new();
    let (app, token) = (w.app.clone(), w.token.clone());
    let (op, _) = w
        .run("recalc_field: formula rewritten", ROWS, job, None, Some(BOX), |finished| {
            let (during, person, bump, version) = (&mut during, &mut person, &mut bump, &mut version);
            let base = base.clone();
            async move {
                for _ in 0..UPDATES {
                    let running = !finished.load(Ordering::SeqCst);
                    let body = update(person, bump, version);
                    let started = Instant::now();
                    let (s, v) = send(&app, "PATCH", &base, &token, Some(body)).await;
                    during.push((started.elapsed(), running));
                    assert_eq!(s, StatusCode::OK, "{v}");
                    if running {
                        tokio::time::sleep(pace).await;
                    }
                }
            }
        })
        .await;
    let done = op.rows;
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert!(done > 0, "the job passed some rows");
    // The person had already written one row, and the job leaves a row that is right as it is. The window holds the person's 200 writes.
    let passed_person_row = i64::from(person_row <= done);
    assert_eq!(op.stats.table("dataset_records").1 - UPDATES as i64, done - passed_person_row, "the job writes each row it passed exactly once, but the one the person had written");
    assert_eq!(
        w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND (data->>'calc')::float8 IS DISTINCT FROM (data->>'amount')::float8 * 3"),
        ROWS - done - (1 - passed_person_row),
        "every row it passed holds the new formula's value, and the rows it did not reach hold the old"
    );
    let all: Vec<Duration> = during.iter().map(|(d, _)| *d).collect();
    let live: Vec<Duration> = during.iter().filter(|(_, running)| *running).map(|(d, _)| *d).collect();
    assert!(!live.is_empty(), "at least one update ran while the job did");
    if done < ROWS {
        extra.push(projection(&op));
    }
    w.ops.push(op);

    // 3. A field becomes sortable. Its index is built from the data.
    w.approve(|m| m.tables[0].fields.iter_mut().find(|f| f.name == "f01").unwrap().indexed = true, "sort by f01").await;
    let job = w.job_of("build_index", "t1");
    let (op, seen) = w.just_run("build_index: one field, every row", ROWS, job, None).await;
    assert_eq!(seen.result.as_ref().unwrap()["records"], ROWS);
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert_eq!(op.stats.table("record_index").0, ROWS, "one index row for each row");
    assert_eq!(w.count("SELECT count(*) FROM record_index WHERE app_slug = $1 AND field = 'f01'"), ROWS);
    assert_eq!(w.count("SELECT count(*) FROM index_status WHERE app_slug = $1 AND field = 'f01' AND state = 'ready'"), 1);
    w.ops.push(op);
    // After every write above, each row's index rows hold what its data holds.
    for (field, column, expr) in INDEXED.into_iter().chain([MADE_SORTABLE]) {
        assert_eq!(w.index_misses(field, column, expr, None), 0, "every row has an index row for {field} that holds its value");
    }

    // 4. A conversion stops after ten batches and starts again. It converts a second table, so the test fits its hour.
    w.preview("t2", RESTART).await;
    w.approve(|m| m.tables[1].fields.iter_mut().find(|f| f.name == "code").unwrap().field_type = FieldType::Number, "second table code is a number").await;
    let job = w.job_of("convert_field", "t2");
    let first_runner = JobRunner::start(&w.state.repository, JOB_KINDS, JobConfig { state: Some(JobState(w.state.clone())), ..fast() }).expect("the runner");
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
    // The lock runs out, as it does 60 seconds after the last heartbeat. A new server starts its runner, finds the job, and resumes it.
    db(move |c| c.execute("UPDATE jobs SET locked_until = NOW() - interval '1 second' WHERE id = $1", &[&job]).unwrap());
    let (op, seen) = w.just_run("convert_field of the second table, after a restart", RESTART - converted_at_stop, job, None).await;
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
        "million_writes_rewrite: restart: the worker was killed with {converted_at_stop} of {RESTART} rows converted (progress {stopped_at}, checkpoint {}). The second attempt converted the other {} and finished. History holds {history} entries for {distinct} rows, so no row was converted twice.",
        checkpoint_at_stop.map(|c| c.to_string()).unwrap_or_default(),
        RESTART - converted_at_stop
    ));
    w.ops.push(op);

    // The person's updates.
    extra.push(format!("million_writes_rewrite: one person updating one record {UPDATES} times, each a PATCH through the API, before and during the recalculation:"));
    extra.push("| When | Updates | Median | p95 | Slowest |".to_string());
    extra.push("| --- | --- | --- | --- | --- |".to_string());
    for (when, d) in [("alone, before the job", &alone), ("while the job ran", &live), ("all of the second 200", &all)] {
        extra.push(format!("| {when} | {} | {} | {} | {} |", d.len(), ms(median(d).unwrap()), ms(p95(d)), ms(*d.iter().max().unwrap())));
    }
    print_report("million_writes_rewrite", &w, &extra);
}

// ---------------------------------------------------------------------------------------------------------------------
// Flagging, bringing in and destroying rows
// ---------------------------------------------------------------------------------------------------------------------

#[tokio::test]
#[ignore = "seeds 1,000,000 rows and flags, imports and purges. CI runs it in release mode: cargo test --release -- --ignored million_writes_loads --exact"]
async fn million_writes_loads() {
    let mut w = world().await;
    let slug = w.slug.clone();
    let mut extra: Vec<String> = Vec::new();
    let flagged = |w: &World| w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND is_ferpa_sensitive");

    // 1. A dataset floor tags every row with a protected category. The route does it in the request. Nothing starts the job
    // `recompute_flags` yet, so it is queued by hand on rows that have lost their flag.
    w.state.settings.write().unwrap().insert("sensitivity.categories".to_string(), json!([{ "id": "phi", "name": "PHI", "protected": true, "detectors": [] }]));
    let (s, listed) = send(&w.app, "GET", "/api/v1/data/datasets", &w.admin, None).await;
    assert_eq!(s, StatusCode::OK, "{listed}");
    let dataset = listed["datasets"].as_array().unwrap().iter().find(|d| d["app_slug"] == json!(slug) && d["table_id"] == json!("t1")).expect("a dataset for the table")["id"].as_str().unwrap().to_string();
    assert_eq!(flagged(&w), 0);
    let before = settled_stats(false);
    let started = Instant::now();
    let (s, v) = send(&w.app, "PUT", &format!("/api/v1/admin/datasets/{dataset}/label-floor"), &w.admin, Some(json!({ "floor": ["phi"], "reason": "Health data is held here" }))).await;
    let total = started.elapsed();
    assert_eq!(s, StatusCode::OK, "{v}");
    let stats = settled_stats(true).minus(&before);
    println!("million_writes: the label-floor route: {} for {ROWS} rows, in one request", secs(total));
    assert_eq!(stats.table("dataset_records").1, ROWS, "every row is updated exactly once");
    assert_eq!(flagged(&w), ROWS, "every row is flagged");
    w.ops.push(Op { name: "label-floor route: protected category on every row (one request)".to_string(), rows: ROWS, total, batches: Some(1), median_batch: None, slowest_batch: None, stats, attempts: None });
    vacuum();
    db({
        let s = slug.clone();
        move |c| c.execute("UPDATE dataset_records SET is_ferpa_sensitive = false WHERE app_slug = $1", &[&s]).unwrap()
    });
    vacuum();
    let job = enqueue(&w.state.repository, "recompute_flags", json!({ "app_slug": slug, "table_id": "t1", "fields": ["note"] }), "compliance@state.edu", None).expect("queued");
    let (op, seen) = w.just_run("recompute_flags: raise the flag on every row", ROWS, job, None).await;
    assert_eq!(seen.result.as_ref().unwrap()["raised"], ROWS, "every row is raised once");
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert_eq!(op.stats.table("dataset_records").1, ROWS, "every row is updated exactly once");
    assert_eq!(flagged(&w), ROWS, "every row is flagged");
    w.ops.push(op);
    vacuum();

    // 2. 100,000 rows are imported from a file.
    let mut csv = String::from("title,amount,bucket,status,due,note,f01\n");
    for i in 1..=IMPORT {
        csv.push_str(&format!("imported-{i},{},{},s{},2027-01-01T00:00:00Z,imported,value-{}\n", ROWS + 10 + i, i % 1000, (i % 5) + 1, i % 9973));
    }
    let req = axum::http::Request::post(format!("/api/v1/apps/{slug}/imports"))
        .header(axum::http::header::AUTHORIZATION, format!("Bearer {}", w.token))
        .header(axum::http::header::CONTENT_LENGTH, csv.len().to_string())
        .header("x-file-name", "million.csv")
        .body(axum::body::Body::from(csv))
        .unwrap();
    let resp = tower::ServiceExt::oneshot(w.app.clone(), req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);
    let bytes = http_body_util::BodyExt::collect(resp.into_body()).await.unwrap().to_bytes();
    let import_id = serde_json::from_slice::<Value>(&bytes).unwrap()["import_id"].as_str().unwrap().to_string();
    let mapping: serde_json::Map<String, Value> = ["title", "amount", "bucket", "status", "due", "note", "f01"].iter().map(|f| (f.to_string(), json!(f))).collect();
    let (s, v) = send(&w.app, "POST", &format!("/api/v1/apps/{slug}/imports/{import_id}/run"), &w.token, Some(json!({ "target_table": "t1", "fields": mapping }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let job: Uuid = v["job_id"].as_str().unwrap().parse().unwrap();
    let (op, seen) = w.just_run("import_run: 100,000 rows from a file", IMPORT, job, None).await;
    assert_eq!(op.attempts, Some(1), "the job ran once");
    assert_eq!(seen.result.as_ref().unwrap()["created_count"], IMPORT, "{:?}", seen.result);
    assert_eq!(op.stats.table("dataset_records").0, IMPORT, "one row inserted for each row of the file");
    assert_eq!(w.live_rows(), ROWS + IMPORT);
    let (history, distinct): (i64, i64) = {
        let s = slug.clone();
        db(move |c| c.query_one("SELECT count(*), count(DISTINCT record_id) FROM record_history WHERE app_slug = $1 AND actor = $2 AND action = 'create'", &[&s, &OWNER]).map(|r| (r.get(0), r.get(1))).unwrap())
    };
    assert_eq!((history, distinct), (IMPORT, IMPORT), "history holds one create for each imported row");
    // What a read sees of an imported row: its index rows, and the value of the formula.
    let mut missing_index = 0;
    for (field, column, expr) in INDEXED {
        let n = w.index_misses(field, column, expr, Some(true));
        println!("million_writes: imported rows with no matching index row for {field}: {n} of {IMPORT}");
        missing_index += n;
    }
    let no_calc = w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND created_by IS NOT NULL AND data->'calc' IS NULL");
    println!("million_writes: imported rows with no value in the formula field: {no_calc} of {IMPORT}");
    assert_eq!(missing_index, 0, "every imported row has an index row for each of the five indexed fields, holding its value");
    assert_eq!(no_calc, 0, "every imported row holds the value of the formula field");
    w.ops.push(op);

    // 3. A person trashes records one request at a time. The retention job ages 100,000 more into trash, the way a policy with a
    // maximum age does, and then destroys them. Those rows are the last 100,000 seeded, made old.
    let mut each: Vec<Duration> = Vec::with_capacity(TRASHED_BY_HAND as usize);
    let (before, started) = (settled_stats(false), Instant::now());
    for n in 1..=TRASHED_BY_HAND {
        let t = Instant::now();
        let (s, v) = send(&w.app, "DELETE", &format!("/api/v1/apps/{slug}/tables/t1/records/rec-{slug}-{n:08}"), &w.token, None).await;
        each.push(t.elapsed());
        assert!(s.is_success(), "{n}: {s} {v}");
    }
    let total = started.elapsed();
    let stats = settled_stats(true).minus(&before);
    assert_eq!(stats.table("dataset_records").1, TRASHED_BY_HAND, "every record is trashed exactly once");
    assert_eq!(w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND deleted_at IS NOT NULL"), TRASHED_BY_HAND);
    extra.push(format!(
        "million_writes_loads: DELETE route: {TRASHED_BY_HAND} records trashed one request each in {} (median {}, p95 {}, slowest {}). At that speed {AGED} records take {}. Each request ran {:.0} transactions and {:.0} scans.",
        secs(total),
        ms(median(&each).unwrap()),
        ms(p95(&each)),
        ms(*each.iter().max().unwrap()),
        minutes(Duration::from_secs_f64(total.as_secs_f64() * AGED as f64 / TRASHED_BY_HAND as f64)),
        stats.commits as f64 / TRASHED_BY_HAND as f64,
        stats.scans as f64 / TRASHED_BY_HAND as f64
    ));
    let first_aged = format!("rec-{slug}-{:08}", ROWS - AGED);
    let (s, first) = (slug.clone(), first_aged.clone());
    db(move |c| {
        c.execute("UPDATE dataset_records SET created_at = created_at - interval '30 years' WHERE app_slug = $1 AND table_id = 't1' AND created_by IS NULL AND id > $2", &[&s, &first]).unwrap();
        c.batch_execute("VACUUM ANALYZE dataset_records").unwrap();
    });
    let policy = Policy {
        id: None,
        name: "Million writes".to_string(),
        scope_kind: "workspace".to_string(),
        classification: None,
        workspace_id: Some(WORKSPACE.to_string()),
        keep_trash_days: 0,
        keep_history_days: None,
        keep_retired_days: 365,
        max_record_age_days: Some(3650),
        on_expiry: "trash".to_string(),
        basis: "A test of purging at scale".to_string(),
        active: true,
        created_by: None,
        created_at: None,
    };
    w.state.repository.save_retention_policy(&policy, "records.officer@state.edu").expect("a policy");
    let trashed = |w: &World| w.count("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 't1' AND deleted_at IS NOT NULL");
    let job = enqueue(&w.state.repository, "purge_expired", json!({}), "test@scaffoldry.internal", None).expect("queued");
    let (op, _) = w.just_run("purge_expired, first run: ages 100,000 rows into trash, in one transaction", AGED, job, Some("SELECT count(*) FROM purge_pending WHERE done")).await;
    if op.attempts != Some(1) {
        w.notes.push(format!(
            "DEFECT: the retention job ran {} times. It holds its lock for 60 seconds, renews it only between batches, and this run was one transaction of {} seconds, so a second worker took the job over while it ran.",
            op.attempts.unwrap_or(0),
            op.total.as_secs()
        ));
    }
    assert_eq!(trashed(&w), AGED, "the aged rows are in trash, and the 200 trashed by hand are destroyed");
    assert_eq!(op.stats.table("dataset_records").1, AGED, "every aged row is trashed exactly once");
    assert_eq!(op.stats.table("record_history").0, AGED, "one history entry for each");
    w.ops.push(op);
    let destroyed_history: i64 = {
        let s = slug.clone();
        db(move |c| c.query_one("SELECT count(*) FROM record_history WHERE app_slug = $1 AND record_id IN (SELECT id FROM dataset_records WHERE app_slug = $1 AND deleted_at IS NOT NULL)", &[&s]).unwrap().get(0))
    };
    let job = enqueue(&w.state.repository, "purge_expired", json!({}), "test@scaffoldry.internal", None).expect("queued");
    let (op, _) = w.just_run("purge_expired, second run: destroys 100,000 trashed rows", AGED, job, Some("SELECT count(*) FROM purge_pending WHERE done")).await;
    if op.attempts != Some(1) {
        w.notes.push(format!("DEFECT: the retention job ran {} times in its second run.", op.attempts.unwrap_or(0)));
    }
    assert_eq!(op.stats.table("dataset_records").2, AGED, "every trashed row is deleted exactly once");
    assert_eq!(trashed(&w), 0, "nothing is left in trash");
    assert_eq!(w.live_rows(), ROWS + IMPORT - AGED - TRASHED_BY_HAND, "the rows of the file are in, and the trashed rows are out");
    assert_eq!(op.stats.table("record_history").2, destroyed_history, "the history of the destroyed rows went with them, and no other");
    assert_eq!(w.count("SELECT (counts->>'records')::bigint FROM purge_certificates WHERE app_slug = $1 ORDER BY run_at DESC LIMIT 1"), AGED, "the certificate counts them");
    w.ops.push(op);

    // What is left of the seeded rows has the index rows it had.
    for (field, column, expr) in INDEXED {
        assert_eq!(w.index_misses(field, column, expr, Some(false)), 0, "every seeded row has an index row for {field} that holds its value");
    }
    print_report("million_writes_loads", &w, &extra);
}
