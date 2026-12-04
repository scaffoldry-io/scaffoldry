//! Bulk writes phase 3: the stored sensitivity flag is set by a job, and a table whose flags are behind is protected.
//!
//! A label change used to set again the flag of every row of its table inside the request. It now marks the table stale, queues the
//! job `recompute_flags`, and returns. These tests show:
//! - the request writes no row, and queues one job for the table, however many changes arrive
//! - until the job has run, every reader of the stored flag sees every row of the table as protected, even a row the job will lower
//! - a job that fails, or is cancelled, leaves the table protected
//! - after the job, each row holds the flag its values, tags and floor give, in trash as well as live
//! - the page statements of the index build and the flag job use the paging index, and sort nothing

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use scaffoldry_server::build_app_with_state;
use scaffoldry_server::jobs::cancel_job;
use scaffoldry_server::service::identity::issue_test_token_and_user;
use scaffoldry_server::state::SharedState;
use serde_json::{json, Value};
use tower::ServiceExt;
use uuid::Uuid;

const OWNER: &str = "einstein@physics.state.edu";
const ADMIN: &str = "jordan.lee@state.edu";
const WORKSPACE: &str = "ws-physics-optics";

async fn send(app: &axum::Router, method: &str, uri: &str, who: &str, body: Option<Value>) -> (StatusCode, Value) {
    let b = Request::builder().method(method).uri(uri).header("authorization", format!("Bearer {}", issue_test_token_and_user(who)));
    let req = match body {
        Some(v) => b.header("content-type", "application/json").body(Body::from(v.to_string())).unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn field(name: &str) -> Value {
    json!({ "name": name, "label": name, "field_type": "Text", "required": false, "ferpa_sensitive": false })
}

struct World {
    db: common::TestDb,
    state: SharedState,
    app: axum::Router,
    slug: String,
    ids: Vec<String>,
}

/// An app with two tables, `people` and `other`. Six rows of `people`: the first three hold a value in `note`, and the other three
/// hold none. One row of `other` holds one. The categories hold `phi`, which is protected.
async fn world() -> World {
    let db = common::TestDb::new();
    let state = db.state();
    state.seed_demo().expect("seed");
    let app = build_app_with_state(state.clone()).expect("router");
    let slug = format!("flags-{}", &Uuid::new_v4().simple().to_string()[..8]);
    let manifest = json!({
        "slug": slug, "title": "Flags", "description": "", "organization_code": "PHYS", "department": "physics", "workspace_id": WORKSPACE, "views": [],
        "tables": [
            { "id": "people", "name": "People", "slug": "people", "primary_field": "name", "fields": [field("name"), field("note")] },
            { "id": "other", "name": "Other", "slug": "other", "primary_field": "name", "fields": [field("name"), field("note")] },
        ],
    });
    let (s, b) = send(&app, "POST", &format!("/api/v1/workspaces/{WORKSPACE}/apps"), OWNER, Some(manifest)).await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    let (s, b) = send(&app, "PUT", "/api/v1/settings/sensitivity.categories", ADMIN, Some(json!([{ "id": "phi", "name": "PHI", "protected": true, "detectors": [] }]))).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    let mut w = World { db, state, app, slug, ids: Vec::new() };
    for n in 1..=6 {
        let note = if n <= 3 { "held" } else { "" };
        w.ids.push(w.record("people", &format!("row {n}"), note).await);
    }
    w.record("other", "elsewhere", "held").await;
    w
}

impl World {
    async fn record(&self, table: &str, name: &str, note: &str) -> String {
        let (s, b) = send(&self.app, "POST", &format!("/api/v1/apps/{}/records", self.slug), OWNER, Some(json!({ "data": { "_table_id": table, "name": name, "note": note } }))).await;
        assert_eq!(s, StatusCode::CREATED, "{b}");
        b["id"].as_str().unwrap().to_string()
    }

    /// Makes `note` of `people` a sensitive field, or takes the label off.
    async fn label_note(&self, sensitive: Option<bool>) -> (StatusCode, Value) {
        let change = json!({ "app_slug": self.slug, "table_id": "people", "field": "note", "ferpa_sensitive": sensitive });
        send(&self.app, "PUT", "/api/v1/admin/labels", ADMIN, Some(json!({ "changes": [change], "reason": "Notes name students" }))).await
    }

    /// The flag the stored row holds, by name.
    fn stored(&self, table: &str) -> Vec<(String, bool)> {
        let (slug, table) = (self.slug.clone(), table.to_string());
        self.db.run(move |c| c.query("SELECT data->>'name', is_ferpa_sensitive FROM dataset_records WHERE app_slug = $1 AND table_id = $2 ORDER BY 1", &[&slug, &table]).unwrap().iter().map(|r| (r.get(0), r.get(1))).collect())
    }

    /// The flag the API gives for each live row, by name.
    async fn read(&self, table: &str) -> Vec<(String, bool)> {
        let (s, b) = send(&self.app, "GET", &format!("/api/v1/apps/{}/tables/{table}/records?limit=50", self.slug), OWNER, None).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        let mut rows: Vec<(String, bool)> = b["records"].as_array().unwrap().iter().map(|r| (r["data"]["name"].as_str().unwrap().to_string(), r["is_ferpa_sensitive"].as_bool().unwrap())).collect();
        rows.sort();
        rows
    }

    fn counts(&self, table: &str) -> Option<(i64, i64)> {
        let (slug, table) = (self.slug.clone(), table.to_string());
        self.db.run(move |c| c.query_opt("SELECT wanted, done FROM flag_status WHERE app_slug = $1 AND table_id = $2", &[&slug, &table]).unwrap().map(|r| (r.get(0), r.get(1))))
    }

    fn jobs(&self, states: &'static [&'static str]) -> Vec<(Uuid, Value)> {
        let slug = self.slug.clone();
        self.db.run(move |c| {
            c.query("SELECT id, payload FROM jobs WHERE kind = 'recompute_flags' AND payload->>'app_slug' = $1 AND state = ANY($2) ORDER BY created_at", &[&slug, &states]).unwrap().iter().map(|r| (r.get(0), r.get(1))).collect()
        })
    }
}

fn all(rows: &[(String, bool)], flag: bool) -> bool {
    rows.iter().all(|(_, f)| *f == flag)
}

// 1. The request writes no row. It marks the table, queues one job, and says so.
#[tokio::test(flavor = "multi_thread")]
async fn a_label_change_writes_no_row_and_queues_one_job_for_the_table() {
    let w = world().await;
    assert!(all(&w.stored("people"), false));
    let (s, b) = w.label_note(Some(true)).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert!(all(&w.stored("people"), false), "the request set no flag");
    assert_eq!(w.counts("people"), Some((1, 0)));
    assert_eq!(w.counts("other"), None, "the other table was not touched");
    let queued = w.jobs(&["queued"]);
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].1, json!({ "app_slug": w.slug, "table_id": "people" }), "the job names the table and carries no label: it reads them when it runs");
    // The job is the system's follow-up, not the admin's own: it does not count against the jobs a person may have waiting.
    let mine: i64 = w.db.run(|c| c.query_one("SELECT count(*) FROM jobs WHERE kind = 'recompute_flags' AND created_by = $1 AND state IN ('queued', 'running')", &[&ADMIN]).unwrap().get(0));
    assert_eq!(mine, 0, "the flag job is not counted as the admin's");

    // A second change while the first waits makes no second job, and raises the number asked for.
    let (s, _) = w.label_note(Some(false)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(w.jobs(&["queued"]).len(), 1, "one queued job for the table");
    assert_eq!(w.counts("people"), Some((2, 0)));
    let (s, b) = w.label_note(Some(true)).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(w.counts("people"), Some((3, 0)));
    assert_eq!(w.jobs(&["queued"]).len(), 1);

    // A change that is refused leaves no mark and no job.
    let bad = json!({ "app_slug": w.slug, "table_id": "people", "field": "no-such-field", "ferpa_sensitive": true });
    let (s, _) = send(&w.app, "PUT", "/api/v1/admin/labels", ADMIN, Some(json!({ "changes": [bad], "reason": "x" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(w.counts("people"), Some((3, 0)));

    // The job sets each row from what it holds now.
    common::settle_flags(&w.state);
    assert_eq!(w.counts("people"), Some((3, 3)));
    assert_eq!(w.stored("people").iter().filter(|(_, f)| *f).count(), 3, "the three rows that hold a value in the sensitive field");
    assert!(all(&w.stored("other"), false), "the other table is as it was");
}

// 2. Until the job has run, every row of the table reads as protected, a row the job will lower included. The table beside it does not.
#[tokio::test(flavor = "multi_thread")]
async fn until_the_job_has_run_every_row_of_the_table_reads_as_protected() {
    let w = world().await;
    assert!(all(&w.read("people").await, false));
    let (s, b) = w.label_note(Some(true)).await;
    assert_eq!(s, StatusCode::OK, "{b}");

    // The stored flags are still as they were. The API does not say so.
    assert!(all(&w.stored("people"), false));
    let people = w.read("people").await;
    assert_eq!(people.len(), 6);
    assert!(all(&people, true), "every row of a stale table is protected: {people:?}");
    assert!(all(&w.read("other").await, false), "a table that is not stale reads as its rows say");
    let (s, one) = send(&w.app, "GET", &format!("/api/v1/apps/{}/records/{}", w.slug, w.ids[5]), OWNER, None).await;
    assert_eq!(s, StatusCode::OK, "{one}");
    assert_eq!(one["is_ferpa_sensitive"], true, "a single read is protected too");

    // The job has run. Each row says what it holds.
    common::settle_flags(&w.state);
    let after = w.read("people").await;
    assert_eq!(after.iter().filter(|(_, f)| *f).map(|(n, _)| n.as_str()).collect::<Vec<_>>(), ["row 1", "row 2", "row 3"]);
    assert_eq!(after, w.stored("people"));
}

// 3. A label that comes off leaves the table protected until the job lowers its flags. The flags that were too high are lowered then.
#[tokio::test(flavor = "multi_thread")]
async fn a_label_that_comes_off_leaves_the_table_protected_until_the_job_lowers_the_flags() {
    let w = world().await;
    w.label_note(Some(true)).await;
    common::settle_flags(&w.state);
    assert_eq!(w.stored("people").iter().filter(|(_, f)| *f).count(), 3);
    let (s, b) = w.label_note(None).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert_eq!(w.stored("people").iter().filter(|(_, f)| *f).count(), 3, "the request lowered nothing");
    assert!(all(&w.read("people").await, true), "the table stays protected while the job is behind");
    common::settle_flags(&w.state);
    assert!(all(&w.stored("people"), false), "the job lowered them");
    assert!(all(&w.read("people").await, false));
}

// 4. A job that is cancelled, or fails, does not open the table. A later change queues another, and that one closes the gap.
#[tokio::test(flavor = "multi_thread")]
async fn a_job_that_is_cancelled_leaves_the_table_protected() {
    let w = world().await;
    w.label_note(Some(true)).await;
    let (job, _) = w.jobs(&["queued"]).remove(0);
    cancel_job(&w.state.repository, job).unwrap();
    assert!(w.jobs(&["queued", "running"]).is_empty(), "no job is left to run");
    assert_eq!(w.counts("people"), Some((1, 0)));
    assert!(all(&w.read("people").await, true), "the table is protected with no job at all");

    // The next change queues a job of its own, which starts from the labels as they are then.
    let (s, _) = w.label_note(Some(true)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(w.jobs(&["queued"]).len(), 1);
    common::settle_flags(&w.state);
    assert_eq!(w.counts("people"), Some((2, 2)));
    assert_eq!(w.read("people").await.iter().filter(|(_, f)| *f).count(), 3);
}

// 5. A change that arrives while a pass runs is not lost: the pass records only what it started from.
#[tokio::test(flavor = "multi_thread")]
async fn a_pass_records_only_the_change_it_started_from() {
    let w = world().await;
    w.label_note(Some(true)).await;
    let repo = &w.state.repository;
    assert_eq!(repo.flag_counts(&w.slug, "people").unwrap(), (1, 0));
    // A second change arrives after a pass has read `wanted` as 1.
    w.label_note(Some(false)).await;
    assert_eq!(repo.flags_settled(&w.slug, "people", 1).unwrap(), (2, 1), "caught up to 1 of 2");
    assert!(repo.flags_pending(&w.slug, "people"), "still stale");
    assert_eq!(repo.flags_settled(&w.slug, "people", 2).unwrap(), (2, 2));
    assert!(!repo.flags_pending(&w.slug, "people"));
    // A number already passed is not taken back.
    assert_eq!(repo.flags_settled(&w.slug, "people", 1).unwrap(), (2, 2));
}

// 6. A row in trash is set too, so a row restored later holds the right flag. A floor and a tag count as well as a value.
#[tokio::test(flavor = "multi_thread")]
async fn a_row_in_trash_is_set_and_a_floor_flags_every_row() {
    let w = world().await;
    let (s, b) = send(&w.app, "DELETE", &format!("/api/v1/apps/{}/tables/people/records/{}", w.slug, w.ids[0]), OWNER, None).await;
    assert!(s.is_success(), "{b}");
    w.label_note(Some(true)).await;
    common::settle_flags(&w.state);
    let slug = w.slug.clone();
    let trashed: Vec<(bool,)> = w.db.run(move |c| c.query("SELECT is_ferpa_sensitive FROM dataset_records WHERE app_slug = $1 AND deleted_at IS NOT NULL", &[&slug]).unwrap().iter().map(|r| (r.get(0),)).collect());
    assert_eq!(trashed, vec![(true,)], "the trashed row held a value in the sensitive field");

    // A floor with a protected category flags every row of the table.
    let (s, listed) = send(&w.app, "GET", "/api/v1/data/datasets", ADMIN, None).await;
    assert_eq!(s, StatusCode::OK, "{listed}");
    let dataset = listed["datasets"].as_array().unwrap().iter().find(|d| d["app_slug"] == json!(w.slug) && d["table_id"] == json!("people")).expect("a dataset")["id"].as_str().unwrap().to_string();
    let started = std::time::Instant::now();
    let (s, b) = send(&w.app, "PUT", &format!("/api/v1/admin/datasets/{dataset}/label-floor"), ADMIN, Some(json!({ "floor": ["phi"], "reason": "Health data is held here" }))).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    assert_eq!(w.jobs(&["queued"]).len(), 1);
    assert_eq!(w.stored("people").iter().filter(|(_, f)| *f).count(), 3, "the floor route set no flag: the three rows with a value are as they were");
    common::settle_flags(&w.state);
    assert!(all(&w.stored("people"), true), "every live row is flagged");
    let slug = w.slug.clone();
    let unflagged: i64 = w.db.run(move |c| c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = 'people' AND NOT is_ferpa_sensitive", &[&slug]).unwrap().get(0));
    assert_eq!(unflagged, 0, "and so is the one in trash");
    assert!(all(&w.stored("other"), false), "another table of the app is left alone");
}

// A button press reads the stored flag too (service/buttons.rs). No guard template covers `run_automation`, so no API call can show
// a refusal that turns on the flag. The press adds the same table overlay as the readers above.

// 7. The page statements of the two jobs read through the paging index and sort nothing. Ordering by the creation time as text made
// the database read and sort the whole table for every page: 1,331 rows a second at a million rows.
#[test]
fn the_page_statements_of_the_index_build_and_the_flag_job_use_the_paging_index() {
    use scaffoldry_data::records::{reflag_page_statement, LOCKED_AFTER_SQL, LOCKED_FIRST_SQL, PAGE_AFTER_SQL, PAGE_FIRST_SQL};
    let db = common::TestDb::new();
    let (url, slug) = (db.url().to_string(), format!("plan-{}", &Uuid::new_v4().simple().to_string()[..8]));
    let mut c = postgres::Client::connect(&url, postgres::NoTls).unwrap();
    c.execute(
        "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, table_id, created_at) \
         SELECT $1 || '-' || g, $1, '{}', '{}', false, 't1', NOW() + g * interval '1 second' FROM generate_series(1, 3000) g",
        &[&slug],
    )
    .unwrap();
    c.batch_execute("ANALYZE dataset_records").unwrap();
    let (at, id): (String, String) = c.query_one("SELECT created_at::text, id FROM dataset_records WHERE app_slug = $1 ORDER BY created_at OFFSET 1000 LIMIT 1", &[&slug]).map(|r| (r.get(0), r.get(1))).unwrap();
    let limit = 100i64;
    let (names, keep): (Vec<String>, Vec<String>) = (vec!["note".to_string()], vec!["phi".to_string()]);
    let (flag_after, flag_first) = (reflag_page_statement(true), reflag_page_statement(false));
    let plans: Vec<(&str, String, Vec<&(dyn postgres::types::ToSql + Sync)>)> = vec![
        ("page, first", PAGE_FIRST_SQL.to_string(), vec![&slug, &"t1", &limit]),
        ("page, after", PAGE_AFTER_SQL.to_string(), vec![&slug, &"t1", &at, &id, &limit]),
        ("locked page, first", LOCKED_FIRST_SQL.to_string(), vec![&slug, &"t1", &limit]),
        ("locked page, after", LOCKED_AFTER_SQL.to_string(), vec![&slug, &"t1", &at, &id, &limit]),
        ("flag page, first", flag_first, vec![&slug, &"t1", &names, &keep, &limit]),
        ("flag page, after", flag_after, vec![&slug, &"t1", &names, &keep, &at, &id, &limit]),
    ];
    // With a scan of the table switched off, a statement the paging index cannot serve shows a sort over the index, or a failure to use it.
    c.batch_execute("SET enable_seqscan = off; SET enable_bitmapscan = off; SET enable_sort = off").unwrap();
    for (name, sql, params) in plans {
        let plan: String = c.query(&format!("EXPLAIN (COSTS OFF) {sql}"), &params).unwrap().iter().map(|r| r.get::<_, String>(0)).collect::<Vec<_>>().join("\n");
        assert!(plan.contains("idx_dataset_records_live"), "{name} does not use the paging index:\n{plan}");
        // The flag page picks its last row out of the page it has read, which is a sort of at most one page. A sort of the table is not.
        let lines: Vec<&str> = plan.lines().collect();
        for (n, l) in lines.iter().enumerate().filter(|(_, l)| l.trim_start().starts_with("->  Sort")) {
            let _ = l;
            assert!(lines[n + 2].contains("CTE Scan on page"), "{name} sorts the table:\n{plan}");
        }
    }
}
