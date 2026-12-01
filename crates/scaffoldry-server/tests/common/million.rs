//! The million-row fixture that `million_rows_test` and `million_writes_test` share: thirty fields, five indexed, one seed.
//!
//! Each test file includes it with `#[path = "common/million.rs"] mod million;`, so only the two that need it compile it.
#![allow(dead_code)]

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use scaffoldry_engine::{AppManifest, AppTable, FieldSpec, FieldType, SelectOption, SelectOptionColor};
use serde_json::Value;
use std::time::{Duration, Instant};
use tower::ServiceExt;

pub const OWNER: &str = "prof.curie@science.state.edu";
pub const WORKSPACE: &str = "ws-bio-lab";
pub const ROWS: i64 = 1_000_000;

pub fn db_url() -> String {
    scaffoldry_server::testing::database_url()
}

pub fn db<R: Send + 'static>(f: impl FnOnce(&mut postgres::Client) -> R + Send + 'static) -> R {
    let url = db_url();
    std::thread::spawn(move || {
        let mut c = postgres::Client::connect(&url, postgres::NoTls).expect("database");
        f(&mut c)
    })
    .join()
    .expect("database thread")
}

pub struct Cleanup(pub String);
impl Drop for Cleanup {
    fn drop(&mut self) {
        let (slug, url) = (self.0.clone(), db_url());
        let _ = std::thread::spawn(move || {
            if let Ok(mut c) = postgres::Client::connect(&url, postgres::NoTls) {
                let _ = c.execute("DELETE FROM record_index WHERE app_slug = $1", &[&slug]);
                let _ = c.execute("DELETE FROM record_audience WHERE app_slug = $1", &[&slug]);
                let _ = c.execute("DELETE FROM record_history WHERE app_slug = $1", &[&slug]);
                let _ = c.execute("DELETE FROM dataset_records WHERE app_slug = $1", &[&slug]);
                let _ = c.execute("DELETE FROM app_manifests WHERE slug = $1", &[&slug]);
            }
        })
        .join();
    }
}

pub fn plain(name: &str, t: FieldType) -> FieldSpec {
    FieldSpec::simple(name, name, t, false, false)
}

pub fn indexed(name: &str, t: FieldType) -> FieldSpec {
    let mut f = plain(name, t);
    f.indexed = true;
    f
}

/// Thirty fields. Five are indexed: `amount`, `status`, `bucket`, `due` and `title`.
pub fn manifest(slug: &str) -> AppManifest {
    let mut status = indexed("status", FieldType::Select);
    status.select_options = ["s1", "s2", "s3", "s4", "s5"]
        .iter()
        .enumerate()
        .map(|(i, id)| SelectOption { id: id.to_string(), label: id.to_string(), color: SelectOptionColor::Neutral, order: i as i32 })
        .collect();
    let mut fields = vec![indexed("amount", FieldType::Number), status, indexed("bucket", FieldType::Number), indexed("due", FieldType::Date), indexed("title", FieldType::Text), plain("note", FieldType::Text)];
    fields.extend((1..=24).map(|i| plain(&format!("f{i:02}"), FieldType::Text)));
    assert_eq!(fields.len(), 30);
    AppManifest {
        slug: slug.to_string(),
        title: "Million".to_string(),
        description: String::new(),
        organization_code: "BIO".to_string(),
        department: "biology".to_string(),
        workspace_id: Some(WORKSPACE.to_string()),
        herm_capability_id: None,
        coordinates: None, sealed: false, integrations: Default::default(), kind: Default::default(),
        custom_domain: None,
        custom_domain_verified: false,
        tables: vec![AppTable { retired_fields: Vec::new(), key: None, unit_field: None, unit_required: false, audience: Vec::new(), id: "t1".to_string(), name: "Things".to_string(), slug: "things".to_string(), description: None, icon: None, fields, primary_field: None, sample_records: vec![] , coordinates: None, sealed: false, row_place: Default::default() }],
        relationships: vec![],
        views: vec![],
        ceds_mappings: Default::default(),
        pages: vec![],
        access: Default::default(),
    }
}

/// Rows 1..=ROWS. `amount` is the row number, `status` s1..s5 in turn, `bucket` is the row number modulo 1,000, so each bucket
/// holds 1,000 rows. `note` is `zebrafish` for ten rows and `standard` for the rest. The other twenty-four fields hold short text.
pub fn seed(slug: &str) -> Duration {
    seed_with(slug, "")
}

/// `seed`, with more keys in each row's data. `extra` is SQL for more `jsonb_build_object` arguments. It may use `g`, the row number, as in `'code', g::text`.
pub fn seed_with(slug: &str, extra: &str) -> Duration {
    let started = Instant::now();
    let s = slug.to_string();
    let extra = if extra.is_empty() { String::new() } else { format!(", {extra}") };
    db(move |c| {
        let fillers: String = (1..=24).map(|i| format!("'f{i:02}', 'value-' || ((g * {i}) % 9973)")).collect::<Vec<_>>().join(", ");
        c.execute(
            &format!(
                "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, table_id, created_at) \
                 SELECT 'rec-' || $1 || '-' || lpad(g::text, 8, '0'), $1, \
                        jsonb_build_object('_table_id', 't1', 'amount', g, 'status', 's' || ((g % 5) + 1), 'bucket', g % 1000, \
                                           'due', to_char(TIMESTAMPTZ '2026-01-01 00:00:00+00' + (g % 3650) * interval '1 day', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), \
                                           'title', 'title-' || g, 'note', CASE WHEN g % 100000 = 42 THEN 'zebrafish' ELSE 'standard' END, {fillers}{extra}), \
                        '{{}}'::jsonb, false, 't1', TIMESTAMPTZ '2026-01-01 00:00:00+00' + g * interval '1 millisecond' \
                 FROM generate_series(1, $2::bigint) AS g"
            ),
            &[&s, &ROWS],
        )
        .expect("records");
        for (field, col, expr) in [
            ("amount", "num", "(data->>'amount')::float8"),
            ("status", "txt", "lower(data->>'status')"),
            ("bucket", "num", "(data->>'bucket')::float8"),
            ("due", "ts", "(data->>'due')::timestamptz"),
            ("title", "txt", "lower(data->>'title')"),
        ] {
            c.execute(
                &format!("INSERT INTO record_index (app_slug, table_id, field, record_id, {col}) SELECT app_slug, 't1', '{field}', id, {expr} FROM dataset_records WHERE app_slug = $1"),
                &[&s],
            )
            .expect("index");
        }
        // The planner reads statistics, and an index-only scan reads the visibility map. A real table has both by now.
        // VACUUM cannot share a transaction, so each is its own statement.
        c.batch_execute("VACUUM ANALYZE dataset_records").expect("vacuum records");
        c.batch_execute("VACUUM ANALYZE record_index").expect("vacuum index");
        // A table that has been loaded has been through its checkpoints. Without this the first writes pay for the load.
        c.batch_execute("CHECKPOINT").expect("checkpoint");
    });
    started.elapsed()
}

pub async fn send(app: &Router, method: &str, uri: &str, token: &str, body: Option<Value>) -> (StatusCode, Value) {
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
