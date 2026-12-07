//! Bulk writes phase 2: the bulk jobs write a page of rows in a few statements, and write only what changed.
//!
//! Each test runs a real job (`convert_field`, `recalc_field`, `import_run`) on a small table that has a declared key, an audience
//! field, a formula and indexed fields, then checks what the single-row write would have left, and that the rows of fields that did not
//! change were not written at all. A row that is written leaves a new physical row version (`ctid`), so an untouched row keeps its `ctid`.

mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use scaffoldry_server::build_app_with_state;
use scaffoldry_server::jobs::{get_job, JobConfig, JobRunner, JobState, JOB_KINDS};
use scaffoldry_server::service::identity::issue_test_token_and_user;
use scaffoldry_server::state::ServerState;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tower::ServiceExt;

const WORKSPACE: &str = "ws-physics-optics";
const OWNER: &str = "einstein@physics.state.edu";
const ADMIN: &str = "jordan.lee@state.edu";

struct World {
    db: common::TestDb,
    state: Arc<ServerState>,
    app: Router,
    owner: String,
    admin: String,
    slug: String,
}

async fn rest(app: &Router, method: &str, uri: &str, token: &str, body: Option<Value>) -> (StatusCode, Value) {
    let b = Request::builder().method(method).uri(uri).header("authorization", format!("Bearer {token}"));
    let req = match body {
        Some(v) => b.header("content-type", "application/json").body(Body::from(v.to_string())).unwrap(),
        None => b.body(Body::empty()).unwrap(),
    };
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn tool_as(w: &World, token: &str, name: &str, args: Value) -> Result<Value, String> {
    let payload = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } });
    let (_, v) = rest(&w.app, "POST", "/api/mcp", token, Some(payload)).await;
    if let Some(err) = v.get("error") {
        return Err(err["message"].as_str().unwrap_or("").to_string());
    }
    if v["result"]["isError"] == true {
        return Err(v["result"]["content"][0]["text"].as_str().unwrap_or("").to_string());
    }
    Ok(v["result"]["structuredContent"].clone())
}

fn field(name: &str, kind: &str, indexed: bool) -> Value {
    json!({ "name": name, "label": name, "field_type": kind, "required": false, "ferpa_sensitive": false, "indexed": indexed })
}

/// `ref` is the key, `who` names the audience, `code` is text (a number after the conversion) and indexed, `amount` and `title` are
/// indexed, and `triple` is a formula over `amount`, also indexed.
fn manifest(slug: &str, code: &str, formula: &str) -> Value {
    let mut triple = field("triple", "Formula", true);
    triple["formula_expression"] = json!(formula);
    let table = json!({
        "id": "cases", "name": "Cases", "slug": "cases", "primary_field": "title",
        "fields": [field("ref", "Text", false), field("who", "Text", false), field("code", code, true), field("amount", "Number", true), field("title", "Text", true), triple],
        "key": { "fields": ["ref"], "case_fold": true },
        "audience": [{ "field": "who", "fields": ["title"] }],
    });
    json!({
        "slug": slug, "title": "Bulk cases", "description": "An app to check bulk writes", "organization_code": "PHYS", "department": "physics",
        "workspace_id": WORKSPACE, "views": [], "tables": [table],
    })
}

async fn world() -> World {
    let files = std::env::temp_dir().join(format!("scaffoldry-bulk2-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&files).unwrap();
    std::env::set_var("SCAFFOLDRY_FILES_DIR", &files);
    let db = common::TestDb::new();
    let state = db.state();
    state.seed_demo().expect("seed");
    let app = build_app_with_state(state.clone()).expect("router");
    let slug = format!("bulk2-{}", &uuid::Uuid::new_v4().to_string()[..8]);
    let w = World { db, state, app, owner: issue_test_token_and_user(OWNER), admin: issue_test_token_and_user(ADMIN), slug };
    let (s, b) = rest(&w.app, "POST", &format!("/api/v1/workspaces/{WORKSPACE}/apps"), &w.owner, Some(manifest(&w.slug, "Text", "{amount} * 3"))).await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    w
}

/// Creates `n` records through the API, as a person does. `code` is the text of `10 * i`.
async fn create(w: &World, n: i64) -> Vec<String> {
    let mut ids = Vec::new();
    for i in 1..=n {
        let data = json!({ "_table_id": "cases", "ref": format!("R-{i}"), "who": format!("user{i}@x.edu"), "code": (10 * i).to_string(), "amount": i, "title": format!("Title {i}") });
        let (s, b) = rest(&w.app, "POST", &format!("/api/v1/apps/{}/records", w.slug), &w.owner, Some(json!({ "data": data }))).await;
        assert_eq!(s, StatusCode::CREATED, "{b}");
        ids.push(b["id"].as_str().unwrap().to_string());
    }
    ids
}

fn fast() -> JobConfig {
    JobConfig { workers: 2, poll_ms: 20, backoff_secs: [0, 0, 0], ..JobConfig::default() }
}

fn wait_for_job(w: &World, id: uuid::Uuid) -> scaffoldry_server::jobs::Job {
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        let job = get_job(&w.state.repository, id).expect("query").expect("job exists");
        if job.state == "done" || job.state == "failed" {
            return job;
        }
        assert!(Instant::now() < deadline, "job stuck in {}", job.state);
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The physical row of every row a door table holds for the app, by what names it. A row that was written has a new one.
fn ctids(w: &World) -> BTreeMap<String, String> {
    let slug = w.slug.clone();
    w.db.run(move |c| {
        let mut out = BTreeMap::new();
        for r in c.query("SELECT 'index/' || record_id || '/' || field || '/' || ord, ctid::text FROM record_index WHERE app_slug = $1", &[&slug]).unwrap() {
            out.insert(r.get(0), r.get(1));
        }
        for r in c.query("SELECT 'key/' || record_id, ctid::text FROM record_keys WHERE app_slug = $1", &[&slug]).unwrap() {
            out.insert(r.get(0), r.get(1));
        }
        for r in c.query("SELECT 'audience/' || record_id || '/' || field || '/' || principal, ctid::text FROM record_audience WHERE app_slug = $1", &[&slug]).unwrap() {
            out.insert(r.get(0), r.get(1));
        }
        out
    })
}

fn written_since(before: &BTreeMap<String, String>, after: &BTreeMap<String, String>) -> Vec<String> {
    after.iter().filter(|(k, v)| before.get(*k) != Some(*v)).map(|(k, _)| k.clone()).collect()
}

async fn approve(w: &World, m: Value, summary: &str) {
    let p = tool_as(w, &w.owner, "propose_app_change", json!({ "workspace_id": WORKSPACE, "manifest": m, "summary": summary })).await.expect("proposed");
    tool_as(w, &w.admin, "decide_proposal", json!({ "proposal_id": p["proposal_id"], "decision": "approve", "rationale": "Reviewed", "digest": p["digest"] })).await.expect("approved");
}

/// Approves a change with a runner going, since an approval may wait for a snapshot job, and waits for the job it queues.
async fn approve_and_run(w: &World, m: Value, summary: &str, kind: &str) -> scaffoldry_server::jobs::Job {
    let runner = JobRunner::start(&w.state.repository, JOB_KINDS, JobConfig { state: Some(JobState(w.state.clone())), ..fast() }).unwrap();
    approve(w, m, summary).await;
    let (slug, k) = (w.slug.clone(), kind.to_string());
    let deadline = Instant::now() + Duration::from_secs(120);
    let id: uuid::Uuid = loop {
        let (slug, k) = (slug.clone(), k.clone());
        if let Some(r) = w.db.run(move |c| c.query_opt("SELECT id FROM jobs WHERE kind = $1 AND payload->>'app_slug' = $2 ORDER BY created_at DESC LIMIT 1", &[&k, &slug]).unwrap()) {
            break r.get(0);
        }
        assert!(Instant::now() < deadline, "the {kind} job was never queued");
        std::thread::sleep(Duration::from_millis(50));
    };
    let job = wait_for_job(w, id);
    runner.stop();
    assert_eq!(job.state, "done", "{:?}", job.error);
    job
}

// 1. A conversion writes the converted field's index rows and nothing else of the index, the keys or the audience.
#[tokio::test(flavor = "multi_thread")]
async fn a_conversion_rewrites_only_the_index_rows_of_the_field_it_changed() {
    let w = world().await;
    let ids = create(&w, 6).await;
    let before = ctids(&w);
    assert!(before.keys().any(|k| k.starts_with("key/")) && before.keys().any(|k| k.starts_with("audience/")), "the rows were keyed and given an audience");
    let job = approve_and_run(&w, manifest(&w.slug, "Number", "{amount} * 3"), "Code is a number", "convert_field").await;
    let batch = job.result.clone().unwrap()["batch_id"].as_str().unwrap().to_string();

    let (slug, b) = (w.slug.clone(), batch.clone());
    let (numbers, at_two, history, distinct): (i64, i64, i64, i64) = w.db.run(move |c| {
        let n = c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND jsonb_typeof(data->'code') = 'number' AND (data->>'code')::float8 = (data->>'amount')::float8 * 10", &[&slug]).unwrap().get(0);
        let v = c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND version = 2", &[&slug]).unwrap().get(0);
        let h = c.query_one("SELECT count(*), count(DISTINCT record_id) FROM record_history WHERE app_slug = $1 AND batch_id::text = $2 AND actor_kind = 'system' AND action = 'update'", &[&slug, &b]).unwrap();
        (n, v, h.get(0), h.get(1))
    });
    assert_eq!((numbers, at_two, history, distinct), (6, 6, 6, 6), "every row holds the number, at version 2, with one history entry in the job's batch");

    let after = ctids(&w);
    let written = written_since(&before, &after);
    assert_eq!(written.len(), 6, "only the six index rows of `code` were written: {written:?}");
    assert!(written.iter().all(|k| k.starts_with("index/") && k.contains("/code/")), "{written:?}");
    let slug = w.slug.clone();
    let code_rows: i64 = w.db.run(move |c| c.query_one("SELECT count(*) FROM record_index WHERE app_slug = $1 AND field = 'code' AND num IS NOT NULL AND txt IS NULL", &[&slug]).unwrap().get(0));
    assert_eq!(code_rows, 6, "the index rows of `code` hold the number now");
    assert_eq!(ids.len(), 6);
}

// 2. A recalculation writes the stored formula value and the index rows of that field. It raises no version and writes no history.
#[tokio::test(flavor = "multi_thread")]
async fn a_recalculation_rewrites_only_the_formula_and_its_index_rows() {
    let w = world().await;
    create(&w, 6).await;
    let before = ctids(&w);
    let slug = w.slug.clone();
    let history_before: i64 = w.db.run(move |c| c.query_one("SELECT count(*) FROM record_history WHERE app_slug = $1", &[&slug]).unwrap().get(0));
    approve_and_run(&w, manifest(&w.slug, "Text", "{amount} * 4"), "Quadruple", "recalc_field").await;
    let slug = w.slug.clone();
    let (right, versions, history): (i64, i64, i64) = w.db.run(move |c| {
        let r = c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND (data->>'triple')::float8 = (data->>'amount')::float8 * 4", &[&slug]).unwrap().get(0);
        let v = c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND version = 1", &[&slug]).unwrap().get(0);
        let h = c.query_one("SELECT count(*) FROM record_history WHERE app_slug = $1", &[&slug]).unwrap().get(0);
        (r, v, h)
    });
    assert_eq!((right, versions, history), (6, 6, history_before), "every value is right, at the version it had, with no new history");
    let written = written_since(&before, &ctids(&w));
    assert_eq!(written.len(), 6, "only the six index rows of `triple` were written: {written:?}");
    assert!(written.iter().all(|k| k.contains("/triple/")), "{written:?}");
}

// 3. An import gives each new row its index rows, its formula value, its key, its audience rows and one `create` entry.
async fn import(w: &World, csv: &str, accept_errors: bool) -> scaffoldry_server::jobs::Job {
    let req = Request::post(format!("/api/v1/apps/{}/imports", w.slug))
        .header(header::AUTHORIZATION, format!("Bearer {}", w.owner))
        .header(header::CONTENT_LENGTH, csv.len().to_string())
        .header("x-file-name", "cases.csv")
        .body(Body::from(csv.to_string()))
        .unwrap();
    let res = w.app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(status, StatusCode::CREATED, "{}", String::from_utf8_lossy(&bytes));
    let import_id = serde_json::from_slice::<Value>(&bytes).unwrap()["import_id"].as_str().unwrap().to_string();
    let mapping = json!({ "target_table": "cases", "column_mappings": { "ref": "ref", "who": "who", "amount": "amount", "title": "title" } });
    let uri = format!("/api/v1/apps/{}/imports/{import_id}/run?accept_errors={accept_errors}", w.slug);
    let (s, body) = rest(&w.app, "POST", &uri, &w.owner, Some(mapping)).await;
    assert!(s.is_success(), "{s} {body}");
    let job_id: uuid::Uuid = body["job_id"].as_str().unwrap().parse().unwrap();
    let runner = JobRunner::start(&w.state.repository, JOB_KINDS, JobConfig { state: Some(JobState(w.state.clone())), ..fast() }).unwrap();
    let job = wait_for_job(w, job_id);
    runner.stop();
    job
}

#[tokio::test(flavor = "multi_thread")]
async fn an_import_writes_index_rows_formula_values_keys_audience_rows_and_history() {
    let w = world().await;
    let mut csv = String::from("ref,who,amount,title\n");
    for i in 1..=8 {
        csv.push_str(&format!("I-{i},imp{i}@x.edu,{i},Imported {i}\n"));
    }
    let job = import(&w, &csv, false).await;
    assert_eq!(job.state, "done", "{:?}", job.error);
    assert_eq!(job.result.clone().unwrap()["created_count"], 8);
    let slug = w.slug.clone();
    let (rows, triple, amount_idx, title_idx, triple_idx, keys, audience, creates): (i64, i64, i64, i64, i64, i64, i64, i64) = w.db.run(move |c| {
        let n = |c: &mut postgres::Client, sql: &str| -> i64 { c.query_one(sql, &[&slug]).unwrap().get(0) };
        (
            n(c, "SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND version = 1"),
            n(c, "SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND (data->>'triple')::float8 = (data->>'amount')::float8 * 3"),
            n(c, "SELECT count(*) FROM record_index WHERE app_slug = $1 AND field = 'amount' AND num IS NOT NULL"),
            n(c, "SELECT count(*) FROM record_index WHERE app_slug = $1 AND field = 'title' AND txt IS NOT NULL"),
            n(c, "SELECT count(*) FROM record_index WHERE app_slug = $1 AND field = 'triple' AND num IS NOT NULL"),
            n(c, "SELECT count(*) FROM record_keys WHERE app_slug = $1"),
            n(c, "SELECT count(*) FROM record_audience WHERE app_slug = $1"),
            n(c, "SELECT count(*) FROM record_history WHERE app_slug = $1 AND action = 'create' AND actor_kind = 'import' AND version = 1"),
        )
    });
    assert_eq!((rows, triple, amount_idx, title_idx, triple_idx), (8, 8, 8, 8, 8), "every imported row has its formula value and its index rows");
    assert_eq!((keys, audience, creates), (8, 8, 8), "a key, an audience row and a `create` entry for each");
}

// 4. A key a second row takes is refused for that row only, as before, in the middle of a page.
#[tokio::test(flavor = "multi_thread")]
async fn an_import_page_with_a_taken_key_rejects_that_row_and_writes_the_rest() {
    let w = world().await;
    create(&w, 1).await;
    let csv = "ref,who,amount,title\nR-1,a@x.edu,1,Again\nN-2,b@x.edu,2,Fresh\nn-2,c@x.edu,3,Twice\nN-4,d@x.edu,4,Last\n";
    let job = import(&w, csv, true).await;
    assert_eq!(job.state, "done", "{:?}", job.error);
    let result = job.result.unwrap();
    assert_eq!((result["created_count"].as_i64(), result["rejected_count"].as_i64()), (Some(2), Some(2)), "{result}");
    let slug = w.slug.clone();
    let (rows, keys): (i64, i64) = w.db.run(move |c| {
        (
            c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1", &[&slug]).unwrap().get(0),
            c.query_one("SELECT count(*) FROM record_keys WHERE app_slug = $1", &[&slug]).unwrap().get(0),
        )
    });
    assert_eq!((rows, keys), (3, 3));
    // Without accept_errors the import stops, with the same words.
    let job = import(&w, "ref,who,amount,title\nN-4,e@x.edu,5,Dup\n", false).await;
    assert_eq!(job.state, "failed");
    assert!(job.error.unwrap_or_default().contains("this key is already used"));
}

fn many_rows(n: i64) -> String {
    let mut csv = String::from("ref,who,amount,title\n");
    for i in 1..=n {
        csv.push_str(&format!("M-{i},m{i}@x.edu,{i},Many {i}\n"));
    }
    csv
}

// Bulk writes phase 4: an import sizes its pages by time. Every row takes a millisecond here, so a page of 1,000 is a second and the
// import must write smaller pages, each about a quarter of a second.
#[tokio::test(flavor = "multi_thread")]
async fn an_import_writes_smaller_pages_when_the_rows_are_slow() {
    let w = world().await;
    w.db.run(|c| common::slow_and_logged(c, "dataset_records", "INSERT", 1_000));
    let job = import(&w, &many_rows(3_000), false).await;
    assert_eq!(job.state, "done", "{:?}", job.error);
    let sizes = w.db.run(|c| common::page_sizes(c, "dataset_records"));
    assert_eq!(sizes.iter().sum::<i64>(), 3_000, "every row was written once: {sizes:?}");
    assert_eq!(sizes[0], 250, "the first page is a quarter of the most an import takes, 1,000: {sizes:?}");
    assert!(sizes[1] < 250 && sizes[2] <= 150, "a slow page makes the next ones smaller: {sizes:?}");
}

// Bulk writes phase 4: an import empties the search index's pending list itself, between its pages. The database is told to let the list
// grow as long as it likes, so only the job can have emptied it.
#[tokio::test(flavor = "multi_thread")]
async fn an_import_empties_the_search_list_between_its_pages() {
    let w = world().await;
    w.db.run(common::long_search_list);
    let job = import(&w, &many_rows(9_000), false).await;
    assert_eq!(job.state, "done", "{:?}", job.error);
    let after = w.db.run(common::pending_rows);
    assert!(after < 4_500, "the import wrote 9,000 rows and the list holds {after} of them, so it was emptied on the way");
}
