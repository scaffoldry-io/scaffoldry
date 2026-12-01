//! Bulk writes phase 2: the batch write keeps every rule of the single-row write.
//!
//! The same edits are made twice on two groups of rows: one at a time through the API (`PATCH`, the single-row path) and as one page
//! through `update_records_in_tx`. What the two leave behind must be the same, field by field: data, version, history, index rows, keys,
//! audience rows and the notice the streams hear. Then each refusal the single-row write makes is made on the page.

mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use postgres::fallible_iterator::FallibleIterator;
use scaffoldry_server::build_app_with_state;
use scaffoldry_server::repository::{ActorKind, RecordWrite};
use scaffoldry_server::repository_batch::{update_records_in_tx, Mode, RowEdit};
use scaffoldry_server::service::history::ctx_for;
use scaffoldry_server::service::identity::issue_test_token_and_user;
use scaffoldry_server::state::{ServerState, SharedState};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

const WORKSPACE: &str = "ws-physics-optics";
const OWNER: &str = "einstein@physics.state.edu";

struct World {
    db: common::TestDb,
    state: SharedState,
    app: Router,
    owner: String,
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

fn field(name: &str, kind: &str, indexed: bool) -> Value {
    json!({ "name": name, "label": name, "field_type": kind, "required": false, "ferpa_sensitive": false, "indexed": indexed })
}

fn manifest(slug: &str) -> Value {
    let mut triple = field("triple", "Formula", true);
    triple["formula_expression"] = json!("{amount} * 3");
    let mut parent = field("parent", "Link", false);
    parent["link_target_table"] = json!("cases");
    let table = json!({
        "id": "cases", "name": "Cases", "slug": "cases", "primary_field": "title",
        "fields": [field("ref", "Text", false), field("who", "Text", false), field("code", "Text", true), field("amount", "Number", true), field("title", "Text", true), triple, parent],
        "key": { "fields": ["ref"], "case_fold": true },
        "audience": [{ "field": "who", "fields": ["title"] }],
    });
    json!({ "slug": slug, "title": "Bulk rules", "description": "Rules of the batch write", "organization_code": "PHYS", "department": "physics", "workspace_id": WORKSPACE, "views": [], "tables": [table] })
}

async fn world() -> World {
    let files = std::env::temp_dir().join(format!("scaffoldry-bulk2r-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&files).unwrap();
    std::env::set_var("SCAFFOLDRY_FILES_DIR", &files);
    let db = common::TestDb::new();
    let state: SharedState = Arc::new(ServerState::connect(db.url()).expect("state"));
    state.seed_demo().expect("seed");
    let app = build_app_with_state(state.clone()).expect("router");
    let slug = format!("rules-{}", &uuid::Uuid::new_v4().to_string()[..8]);
    let w = World { db, state, app, owner: issue_test_token_and_user(OWNER), slug };
    let (s, b) = rest(&w.app, "POST", &format!("/api/v1/workspaces/{WORKSPACE}/apps"), &w.owner, Some(manifest(&w.slug))).await;
    assert_eq!(s, StatusCode::CREATED, "{b}");
    w
}

fn data(group: &str, i: i64) -> Value {
    json!({ "_table_id": "cases", "ref": format!("{group}-{i}"), "who": format!("{group}{i}@x.edu"), "code": (10 * i).to_string(), "amount": i, "title": format!("Title {i}") })
}

async fn create(w: &World, group: &str, n: i64) -> Vec<String> {
    let mut ids = Vec::new();
    for i in 1..=n {
        let (s, b) = rest(&w.app, "POST", &format!("/api/v1/apps/{}/records", w.slug), &w.owner, Some(json!({ "data": data(group, i) }))).await;
        assert_eq!(s, StatusCode::CREATED, "{b}");
        ids.push(b["id"].as_str().unwrap().to_string());
    }
    ids
}

/// What a row leaves behind, with the group's prefix taken out so the two groups can be compared.
fn left_behind(w: &World, group: &str, ids: &[String]) -> Vec<Value> {
    let (slug, group, ids) = (w.slug.clone(), group.to_string(), ids.to_vec());
    w.db.run(move |c| {
        let lower = group.to_lowercase();
        let strip = |s: String| s.replace(&format!("{group}-"), "G-").replace(&group, "G").replace(&format!("{lower}-"), "G-").replace(&lower, "G");
        let mut out = Vec::new();
        for id in &ids {
            let r = c.query_one("SELECT data, version FROM dataset_records WHERE app_slug = $1 AND id = $2", &[&slug, id]).unwrap();
            let (d, v): (Value, i32) = (r.get(0), r.get(1));
            let history: Vec<Value> = c
                .query("SELECT version, action, changes, actor, actor_kind FROM record_history WHERE app_slug = $1 AND record_id = $2 ORDER BY id", &[&slug, id])
                .unwrap()
                .iter()
                .map(|h| json!({ "version": h.get::<_, i32>(0), "action": h.get::<_, String>(1), "changes": strip(h.get::<_, Value>(2).to_string()), "actor": h.get::<_, String>(3), "kind": h.get::<_, String>(4) }))
                .collect();
            let index: Vec<String> = c
                .query("SELECT field || ':' || ord || ':' || COALESCE(num::text, '') || ':' || COALESCE(txt, '') FROM record_index WHERE record_id = $1 ORDER BY 1", &[id])
                .unwrap()
                .iter()
                .map(|r| r.get(0))
                .collect();
            let key: Option<String> = c.query_opt("SELECT key_text FROM record_keys WHERE record_id = $1", &[id]).unwrap().map(|r| strip(r.get(0)));
            let audience: Vec<String> = c.query("SELECT field || ':' || principal FROM record_audience WHERE record_id = $1 ORDER BY 1", &[id]).unwrap().iter().map(|r| strip(r.get(0))).collect();
            out.push(json!({ "data": strip(d.to_string()), "version": v, "history": history, "index": index, "key": key, "audience": audience }));
        }
        out
    })
}

/// The five edits both groups get: a code and an amount (the formula follows), a key, an audience name, nothing at all, and two at once.
fn edited(old: &Value, i: i64) -> Value {
    let mut d = old.clone();
    let o = d.as_object_mut().unwrap();
    o.remove("triple");
    match i {
        1 => {
            o.insert("code".into(), json!("changed"));
            o.insert("amount".into(), json!(100));
        }
        2 => {
            let r = o["ref"].as_str().unwrap().replace("-2", "-two");
            o.insert("ref".into(), json!(r));
        }
        3 => {
            let who = o["who"].as_str().unwrap().replace('3', "three");
            o.insert("who".into(), json!(who));
        }
        4 => {}
        _ => {
            o.insert("title".into(), json!("Retitled"));
            o.insert("code".into(), json!("both"));
        }
    }
    d
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_leaves_what_the_same_edits_one_at_a_time_leave() {
    let w = world().await;
    let a = create(&w, "ZA", 5).await;
    let b = create(&w, "ZB", 5).await;

    // Group A, one request each. The person sends all of the data, as the grid does.
    for (i, id) in a.iter().enumerate() {
        let i = i as i64 + 1;
        let current: Value = {
            let (slug, id) = (w.slug.clone(), id.clone());
            w.db.run(move |c| c.query_one("SELECT data FROM dataset_records WHERE app_slug = $1 AND id = $2", &[&slug, &id]).unwrap().get(0))
        };
        let (s, body) = rest(&w.app, "PATCH", &format!("/api/v1/apps/{}/records/{id}", w.slug), &w.owner, Some(json!({ "data": edited(&current, i), "version": 1 }))).await;
        assert_eq!(s, StatusCode::OK, "{body}");
    }

    // Group B, one page. The same transaction reads the rows under a lock, as a job does.
    let (state, slug, ids) = (w.state.clone(), w.slug.clone(), b.clone());
    let listener_url = w.db.url().to_string();
    let notices = w.db.run(move |c| {
        let mut listener = postgres::Client::connect(&listener_url, postgres::NoTls).unwrap();
        listener.batch_execute("LISTEN scaffoldry_changes").unwrap();
        let mut tx = c.transaction().unwrap();
        let rows = tx.query("SELECT id, data, version FROM dataset_records WHERE app_slug = $1 AND id = ANY($2) AND deleted_at IS NULL ORDER BY id FOR UPDATE", &[&slug, &ids]).unwrap();
        let mut edits = Vec::new();
        for r in &rows {
            let (id, old, version): (String, Value, i32) = (r.get(0), r.get(1), r.get(2));
            let i = ids.iter().position(|x| *x == id).unwrap() as i64 + 1;
            edits.push(RowEdit { id, version, new: edited(&old, i), old, expected_version: Some(1) });
        }
        let ctx = ctx_for(OWNER, ActorKind::User, &slug, &json!({ "_table_id": "cases" }), &state);
        let done = update_records_in_tx(&mut tx, &slug, "cases", edits, Mode::Record, &ctx).unwrap();
        assert_eq!(done.len(), 5);
        tx.commit().unwrap();
        listener.batch_execute("SELECT 1").unwrap();
        let heard: Vec<String> = listener.notifications().iter().map(|n| Ok(n.payload().to_string())).collect().unwrap();
        heard
    });
    assert_eq!(notices.len(), 4, "a notice for each row that was written, and none for the row that did not change: {notices:?}");
    assert!(notices.iter().all(|n| n.contains("\"kind\":\"update\"") && n.contains("\"version\":2")), "{notices:?}");

    let (left_a, left_b) = (left_behind(&w, "ZA", &a), left_behind(&w, "ZB", &b));
    for (i, (x, y)) in left_a.iter().zip(&left_b).enumerate() {
        assert_eq!(x, y, "row {} differs between the single write and the page", i + 1);
    }
    assert_eq!(left_a[3]["version"], 1, "a write that changes nothing raises no version");
    assert_eq!(left_a[3]["history"].as_array().unwrap().len(), 1, "and adds no history entry");
    assert_eq!(left_a[0]["version"], 2);
    assert_eq!(left_a[0]["history"][1]["kind"], "user");
    assert!(left_a[0]["data"].as_str().unwrap().contains("\"triple\":300"), "the stored formula followed the amount: {}", left_a[0]["data"]);
}

fn page(w: &World, ids: &[String], make: impl FnOnce(&[(String, Value, i32)]) -> Vec<RowEdit> + Send + 'static) -> Result<Vec<(String, RecordWrite)>, postgres::Error> {
    let (state, slug, ids) = (w.state.clone(), w.slug.clone(), ids.to_vec());
    w.db.run(move |c| {
        let mut tx = c.transaction().unwrap();
        let rows: Vec<(String, Value, i32)> = tx
            .query("SELECT id, data, version FROM dataset_records WHERE app_slug = $1 AND id = ANY($2) AND deleted_at IS NULL ORDER BY id FOR UPDATE", &[&slug, &ids])
            .unwrap()
            .iter()
            .map(|r| (r.get(0), r.get(1), r.get(2)))
            .collect();
        let ctx = ctx_for(OWNER, ActorKind::User, &slug, &json!({ "_table_id": "cases" }), &state);
        let done = update_records_in_tx(&mut tx, &slug, "cases", make(&rows), Mode::Record, &ctx)?;
        tx.commit()?;
        Ok(done)
    })
}

fn state_of(w: &World, id: &str) -> (Value, i32, i64) {
    let (slug, id) = (w.slug.clone(), id.to_string());
    w.db.run(move |c| {
        let r = c.query_one("SELECT data, version, (SELECT count(*) FROM record_history h WHERE h.record_id = d.id) FROM dataset_records d WHERE app_slug = $1 AND id = $2", &[&slug, &id]).unwrap();
        (r.get(0), r.get(1), r.get(2))
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn a_row_at_another_version_is_reported_and_not_written_and_the_rest_of_the_page_is() {
    let w = world().await;
    let ids = create(&w, "ZA", 3).await;
    // Another writer moves row 2 to version 2 after the page was planned, and row 3 goes to trash.
    let (s, b) = rest(&w.app, "PATCH", &format!("/api/v1/apps/{}/records/{}", w.slug, ids[1]), &w.owner, Some(json!({ "data": { "_table_id": "cases", "ref": "ZA-2", "who": "ZA2@x.edu", "code": "20", "amount": 2, "title": "Moved" }, "version": 1 }))).await;
    assert_eq!(s, StatusCode::OK, "{b}");
    let (s, _) = rest(&w.app, "DELETE", &format!("/api/v1/apps/{}/records/{}", w.slug, ids[2]), &w.owner, None).await;
    assert!(s.is_success());

    let (all, before) = (ids.clone(), [state_of(&w, &ids[0]), state_of(&w, &ids[1]), state_of(&w, &ids[2])]);
    let done = page(&w, &all, move |rows| {
        // The page was planned from what it read, but asks for version 1 of each, as a caller that read an older page does.
        rows.iter().map(|(id, old, version)| RowEdit { id: id.clone(), version: *version, old: old.clone(), new: json!({ "_table_id": "cases", "ref": old["ref"], "who": old["who"], "code": "page", "amount": old["amount"], "title": old["title"] }), expected_version: Some(1) }).collect()
    })
    .unwrap();
    let by: std::collections::HashMap<String, RecordWrite> = done.into_iter().collect();
    assert!(matches!(by[&ids[0]], RecordWrite::Saved(2)), "{:?}", by[&ids[0]]);
    assert!(matches!(by[&ids[1]], RecordWrite::Conflict(2)), "a version that moved is a conflict, with the version it holds: {:?}", by[&ids[1]]);
    // The trashed row is not read by a page of live rows, so it is simply not in the page.
    assert!(!by.contains_key(&ids[2]));
    assert_eq!(state_of(&w, &ids[1]), before[1], "the row at another version is untouched, with no history entry");
    assert_eq!(state_of(&w, &ids[2]), before[2], "a trashed row is untouched");
    assert_eq!(state_of(&w, &ids[0]).1, 2);

    // A row that is trashed, or whose version moved, after the page read it is reported and left alone.
    let (state, slug, id0, id2) = (w.state.clone(), w.slug.clone(), ids[0].clone(), ids[2].clone());
    let stale = w.db.run(move |c| {
        let mut tx = c.transaction().unwrap();
        let ctx = ctx_for(OWNER, ActorKind::User, &slug, &json!({ "_table_id": "cases" }), &state);
        let old = json!({ "_table_id": "cases", "ref": "ZA-3", "who": "ZA3@x.edu", "code": "30", "amount": 3, "title": "Title 3" });
        let edits = vec![
            RowEdit { id: id2.clone(), version: 1, old: old.clone(), new: json!({ "_table_id": "cases", "ref": "ZA-3", "code": "x" }), expected_version: None },
            RowEdit { id: id0.clone(), version: 1, old: old.clone(), new: json!({ "_table_id": "cases", "ref": "ZA-1", "code": "y" }), expected_version: None },
        ];
        update_records_in_tx(&mut tx, &slug, "cases", edits, Mode::Record, &ctx).unwrap()
    });
    let by: std::collections::HashMap<String, RecordWrite> = stale.into_iter().collect();
    assert!(matches!(by[&ids[2]], RecordWrite::Missing), "a trashed row is missing: {:?}", by[&ids[2]]);
    assert!(matches!(by[&ids[0]], RecordWrite::Conflict(2)), "a version that moved under the page is a conflict: {:?}", by[&ids[0]]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_cannot_take_a_key_another_row_holds() {
    let w = world().await;
    let ids = create(&w, "ZA", 2).await;
    let before = [state_of(&w, &ids[0]), state_of(&w, &ids[1])];
    let result = page(&w, &ids, |rows| {
        rows.iter().map(|(id, old, version)| RowEdit { id: id.clone(), version: *version, old: old.clone(), new: { let mut n = old.clone(); n["ref"] = json!("  za-1 "); n }, expected_version: None }).collect()
    });
    let err = result.expect_err("the key of row 1 is taken by row 1 itself, and row 2 may not have it");
    assert!(scaffoldry_data::keys::is_taken(&err), "{err}");
    assert_eq!([state_of(&w, &ids[0]), state_of(&w, &ids[1])], before, "nothing of the page was kept");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_cannot_write_a_unit_that_is_not_on_the_list() {
    let w = world().await;
    let ids = create(&w, "ZA", 2).await;
    let slug = w.slug.clone();
    w.db.run(move |c| c.execute("UPDATE datasets SET unit_spec = '{\"field\":\"code\",\"hierarchy\":\"nowhere\"}' WHERE app_slug = $1", &[&slug]).unwrap());
    let before = [state_of(&w, &ids[0]), state_of(&w, &ids[1])];
    let err = page(&w, &ids, |rows| {
        rows.iter().map(|(id, old, version)| RowEdit { id: id.clone(), version: *version, old: old.clone(), new: { let mut n = old.clone(); n["code"] = json!("not-a-unit"); n }, expected_version: None }).collect()
    })
    .expect_err("the unit is refused");
    assert!(scaffoldry_data::units::is_refused(&err), "{err}");
    assert_eq!([state_of(&w, &ids[0]), state_of(&w, &ids[1])], before);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_row_that_changes_a_link_is_written_alone_and_its_links_follow() {
    let w = world().await;
    let ids = create(&w, "ZA", 3).await;
    let (target, third) = (ids[0].clone(), ids[2].clone());
    let done = page(&w, &ids, move |rows| {
        rows.iter()
            .map(|(id, old, version)| {
                let mut n = old.clone();
                n["code"] = json!("linked");
                if *id == third {
                    n["parent"] = json!(target.clone());
                }
                RowEdit { id: id.clone(), version: *version, old: old.clone(), new: n, expected_version: None }
            })
            .collect()
    })
    .unwrap();
    assert!(done.iter().all(|(_, r)| matches!(r, RecordWrite::Saved(2))), "{done:?}");
    let (slug, third) = (w.slug.clone(), ids[2].clone());
    let links: Vec<(String, String)> = w.db.run(move |c| c.query("SELECT field, to_record FROM record_links WHERE app_slug = $1 AND from_record = $2", &[&slug, &third]).unwrap().iter().map(|r| (r.get(0), r.get(1))).collect());
    assert_eq!(links, vec![("parent".to_string(), ids[0].clone())], "the link row of the row that changed its link");
    assert_eq!(state_of(&w, &ids[2]).2, 2, "one history entry for the create and one for the write");
}
