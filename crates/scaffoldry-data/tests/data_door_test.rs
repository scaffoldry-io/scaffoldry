//! The data crate's functions, run against temporary tables of the shape the migrations make, in a transaction that rolls
//! back. The real schema is exercised by the server's own tests. These show each function does what it says.

use postgres::{Client, NoTls, Transaction};
use scaffoldry_data::{audience, index, keys, labels, records, shares};
use serde_json::json;

const URL: &str = "postgres://scaffoldry:scaffoldry_dev_password@127.0.0.1:5433/scaffoldry";

fn url() -> String {
    std::env::var("DATABASE_URL").unwrap_or_else(|_| URL.to_string())
}

fn shapes(tx: &mut Transaction<'_>) {
    tx.batch_execute(
        "CREATE TEMP TABLE dataset_records (id text PRIMARY KEY, app_slug text NOT NULL, data jsonb NOT NULL, ceds_mapping jsonb NOT NULL, \
           is_ferpa_sensitive boolean NOT NULL, created_by text, table_id text NOT NULL, version int NOT NULL DEFAULT 1, \
           created_at timestamptz NOT NULL DEFAULT NOW(), deleted_at timestamptz, deleted_by text, delete_batch uuid, tags text[] NOT NULL DEFAULT '{}') ON COMMIT DROP;
         CREATE TEMP TABLE record_index (app_slug text NOT NULL, table_id text NOT NULL, field text NOT NULL, record_id text NOT NULL, \
           num float8, txt text, ts timestamptz, ord int2 NOT NULL, PRIMARY KEY (record_id, field, ord)) ON COMMIT DROP;
         CREATE TEMP TABLE data_labels (app_slug text NOT NULL, table_id text NOT NULL, field text NOT NULL, ferpa_sensitive boolean NOT NULL, \
           note text NOT NULL, set_by text NOT NULL, categories text[] NOT NULL DEFAULT '{}', set_at timestamptz NOT NULL DEFAULT NOW(), \
           PRIMARY KEY (app_slug, table_id, field)) ON COMMIT DROP;
         CREATE TEMP TABLE datasets (id text PRIMARY KEY, app_slug text NOT NULL, table_id text NOT NULL, key_spec jsonb, unit_spec jsonb, audience_spec jsonb, label_floor text[] NOT NULL DEFAULT '{}', UNIQUE (app_slug, table_id)) ON COMMIT DROP;
         CREATE TEMP TABLE record_audience (app_slug text NOT NULL, table_id text NOT NULL, record_id text NOT NULL, field text NOT NULL, kind text NOT NULL, principal text NOT NULL, \
           accepted boolean NOT NULL DEFAULT TRUE, accepted_by text, accepted_at timestamptz, PRIMARY KEY (record_id, field, principal)) ON COMMIT DROP;
         CREATE TEMP TABLE record_keys (app_slug text NOT NULL, table_id text NOT NULL, key_text text NOT NULL, record_id text NOT NULL, \
           CONSTRAINT uq_record_keys UNIQUE (app_slug, table_id, key_text), CONSTRAINT uq_record_keys_record UNIQUE (record_id)) ON COMMIT DROP;",
    )
    .expect("temporary tables");
}

fn new<'a>(id: &'a str, data: &'a serde_json::Value, none: &'a serde_json::Value) -> records::NewRecord<'a> {
    records::NewRecord { id, app_slug: "app", data, ceds_mapping: none, is_ferpa_sensitive: false, created_by: Some("ann"), table_id: "t1" }
}

#[test]
fn a_record_is_inserted_saved_trashed_and_restored() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    let (v1, v2, none) = (json!({"a": 1}), json!({"a": 2}), json!({}));
    records::insert(&mut tx, &new("r1", &v1, &none)).unwrap();
    assert_eq!(records::live_for_update(&mut tx, "app", "r1").unwrap(), Some((v1.clone(), 1)));
    assert_eq!(records::save_data(&mut tx, "app", "r1", &v2, "t2").unwrap(), 2);
    records::set_data(&mut tx, "app", "r1", &v1).unwrap();
    assert_eq!(records::live_version(&mut tx, "app", "r1").unwrap(), Some(2));

    assert!(records::soft_delete(&mut tx, "app", "r1", Some(1), "ann", None).unwrap().is_none(), "a stale version moves nothing");
    let gone = records::soft_delete(&mut tx, "app", "r1", Some(2), "ann", None).unwrap().expect("trashed");
    assert_eq!((gone.version, gone.table_id.as_str(), &gone.data), (2, "t2", &v1));
    assert_eq!(records::live_version(&mut tx, "app", "r1").unwrap(), None);
    assert!(records::live_for_update(&mut tx, "app", "r1").unwrap().is_none());

    assert!(records::restore(&mut tx, "app", "r1").unwrap().is_some());
    assert!(records::restore(&mut tx, "app", "r1").unwrap().is_none(), "a live record is not in trash");
    assert_eq!(records::live_version(&mut tx, "app", "r1").unwrap(), Some(2));
}

#[test]
fn an_upsert_raises_the_version_of_an_existing_record() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    let (v1, v2, none) = (json!({"a": 1}), json!({"a": 2}), json!({}));
    assert!(records::data_for_update(&mut tx, "r1").unwrap().is_none());
    assert_eq!(records::upsert(&mut tx, &new("r1", &v1, &none)).unwrap(), 1);
    assert_eq!(records::data_for_update(&mut tx, "r1").unwrap(), Some(v1));
    assert_eq!(records::upsert(&mut tx, &new("r1", &v2, &none)).unwrap(), 2);
}

#[test]
fn index_rows_are_stored_and_removed_by_record_field_and_table() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    let row = |field: &str| index::IndexRow { field: field.into(), ord: 0, num: Some(1.0), txt: Some("x".into()), ts: None };
    let rows = vec![("r1".to_string(), row("f")), ("r1".to_string(), row("g")), ("r2".to_string(), row("f"))];
    index::insert_rows(&mut tx, "app", "t1", &rows).unwrap();
    index::insert_rows(&mut tx, "app", "t1", &rows).unwrap();
    let count = |tx: &mut Transaction<'_>| tx.query_one("SELECT count(*) FROM record_index", &[]).unwrap().get::<_, i64>(0);
    assert_eq!(count(&mut tx), 3, "a repeat leaves rows as they are");
    index::delete_for_record(&mut tx, "r1").unwrap();
    assert_eq!(count(&mut tx), 1);
    index::delete_for_fields(&mut tx, "app", "t1", &["f".to_string()]).unwrap();
    assert_eq!(count(&mut tx), 0);
    index::insert_rows(&mut tx, "app", "t1", &rows).unwrap();
    index::delete_for_table(&mut tx, "app", "t1").unwrap();
    assert_eq!(count(&mut tx), 0);
}

#[test]
fn labels_are_set_listed_given_a_category_and_removed() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    labels::set_sensitive(&mut tx, "app", "t1", "ssn", true, "why", "ann").unwrap();
    labels::add_category(&mut tx, "app", "t1", "ssn", "pii", "n2", "bob").unwrap();
    labels::add_category(&mut tx, "app", "t1", "ssn", "pii", "n2", "bob").unwrap();
    labels::add_category(&mut tx, "app", "t1", "email", "contact", "n3", "bob").unwrap();
    let mut all = labels::list(&mut tx).unwrap();
    all.sort_by(|a, b| a.field.cmp(&b.field));
    assert_eq!(all.len(), 2);
    assert_eq!((all[0].field.as_str(), all[0].ferpa_sensitive, all[0].categories.clone()), ("email", false, vec!["contact".to_string()]));
    assert_eq!((all[1].field.as_str(), all[1].ferpa_sensitive, all[1].categories.clone()), ("ssn", true, vec!["pii".to_string()]));
    labels::remove(&mut tx, "app", "t1", "ssn").unwrap();
    assert_eq!(labels::list(&mut tx).unwrap().len(), 1);
}

#[test]
fn a_key_text_is_trimmed_and_folded_by_rule_and_blank_when_a_field_is_empty() {
    let fold = keys::KeySpec { fields: vec!["a".into(), "b".into()], case_fold: true };
    let keep = keys::KeySpec { fields: vec!["a".into(), "b".into()], case_fold: false };
    assert_eq!(keys::key_text(&json!({"a": "  Ab ", "b": 7}), &fold), keys::key_text(&json!({"a": "aB", "b": "7"}), &fold));
    assert_ne!(keys::key_text(&json!({"a": "Ab", "b": 7}), &keep), keys::key_text(&json!({"a": "aB", "b": 7}), &keep));
    assert_eq!(keys::key_text(&json!({"a": " x ", "b": "y"}), &keep), keys::key_text(&json!({"a": "x", "b": " y"}), &keep));
    assert_ne!(keys::key_text(&json!({"a": "xy", "b": ""}), &keep), Some("xy".to_string()), "a blank field leaves no key");
    for blank in [json!({"a": "x"}), json!({"a": "x", "b": null}), json!({"a": "x", "b": "   "})] {
        assert_eq!(keys::key_text(&blank, &keep), None);
    }
    // Two fields do not run together: ("ab", "c") is not ("a", "bc").
    assert_ne!(keys::key_text(&json!({"a": "ab", "b": "c"}), &keep), keys::key_text(&json!({"a": "a", "b": "bc"}), &keep));
}

#[test]
fn a_key_is_unique_freed_by_clear_and_found_by_its_text() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    tx.execute("INSERT INTO datasets (id, app_slug, table_id) VALUES ('ds1', 'app', 't1'), ('ds2', 'app', 't2')", &[]).unwrap();
    assert!(keys::spec_for(&mut tx, "app", "t1").unwrap().is_none());
    // A table with no key writes nothing.
    keys::write(&mut tx, "app", "t1", "r1", &json!({"code": "A"})).unwrap();
    assert_eq!(tx.query_one("SELECT count(*) FROM record_keys", &[]).unwrap().get::<_, i64>(0), 0);

    let spec = keys::KeySpec { fields: vec!["code".into()], case_fold: true };
    assert_eq!(keys::declare(&mut tx, "app", "t1", Some(&spec)).unwrap(), Ok(0));
    assert_eq!(keys::spec_for(&mut tx, "app", "t1").unwrap(), Some(spec.clone()));
    keys::write(&mut tx, "app", "t1", "r1", &json!({"code": " A1 "})).unwrap();
    assert_eq!(keys::find(&mut tx, "app", "t1", "a1").unwrap(), Some("r1".to_string()));
    assert_eq!(keys::find(&mut tx, "app", "t2", "a1").unwrap(), None, "another table has its own keys");
    // The same record changes its key. Its old text is free.
    keys::write(&mut tx, "app", "t1", "r1", &json!({"code": "B"})).unwrap();
    assert_eq!(keys::find(&mut tx, "app", "t1", "a1").unwrap(), None);
    // A second record cannot take it. The error is the unique violation and says nothing else.
    let mut sp = tx.transaction().unwrap();
    let err = keys::write(&mut sp, "app", "t1", "r2", &json!({"code": "b"})).unwrap_err();
    assert!(keys::is_taken(&err), "{err}");
    drop(sp);
    keys::clear(&mut tx, "r1").unwrap();
    keys::write(&mut tx, "app", "t1", "r2", &json!({"code": "b"})).unwrap();
    // A record with no key text holds none.
    keys::write(&mut tx, "app", "t1", "r2", &json!({"code": ""})).unwrap();
    assert_eq!(keys::find(&mut tx, "app", "t1", "b").unwrap(), None);
}

#[test]
fn declaring_a_key_keys_live_rows_and_lists_the_groups_that_share_one() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    tx.execute("INSERT INTO datasets (id, app_slug, table_id) VALUES ('ds1', 'app', 't1')", &[]).unwrap();
    let none = json!({});
    for (id, code) in [("r1", "A"), ("r2", " a"), ("r3", "B"), ("r4", "b "), ("r5", "C"), ("r6", "a")] {
        let data = json!({ "code": code });
        records::insert(&mut tx, &new(id, &data, &none)).unwrap();
    }
    // r5 is in trash and holds no key. r7 is in another table.
    records::soft_delete(&mut tx, "app", "r5", None, "ann", None).unwrap();
    let spec = keys::KeySpec { fields: vec!["code".into()], case_fold: true };
    let dups = keys::declare(&mut tx, "app", "t1", Some(&spec)).unwrap().unwrap_err();
    assert_eq!(dups.groups, vec![vec!["r1".to_string(), "r2".to_string(), "r6".to_string()], vec!["r3".to_string(), "r4".to_string()]]);
    assert_eq!(dups.more, 0);

    // With the extras gone, the declaration keys the rest. A repeat of the same key does it again from scratch.
    records::soft_delete(&mut tx, "app", "r2", None, "ann", None).unwrap();
    records::soft_delete(&mut tx, "app", "r6", None, "ann", None).unwrap();
    records::soft_delete(&mut tx, "app", "r4", None, "ann", None).unwrap();
    assert_eq!(keys::declare(&mut tx, "app", "t1", Some(&spec)).unwrap(), Ok(2));
    assert_eq!(keys::find(&mut tx, "app", "t1", "b").unwrap(), Some("r3".to_string()));
    // Taking the key off frees all of them.
    assert_eq!(keys::declare(&mut tx, "app", "t1", None).unwrap(), Ok(0));
    assert!(keys::spec_for(&mut tx, "app", "t1").unwrap().is_none());
    assert_eq!(tx.query_one("SELECT count(*) FROM record_keys", &[]).unwrap().get::<_, i64>(0), 0);
}

fn share_shapes(tx: &mut Transaction<'_>) {
    tx.batch_execute(
        "CREATE TEMP TABLE row_shares (id uuid PRIMARY KEY, dataset_id text NOT NULL, app_slug text NOT NULL, table_id text NOT NULL, records text[] NOT NULL, \
           grantee text NOT NULL, access text NOT NULL, fields text[] NOT NULL, kind text NOT NULL, categories text[] NOT NULL DEFAULT '{}', justification text NOT NULL, \
           requested_by text NOT NULL, requested_at timestamptz NOT NULL DEFAULT NOW(), expires_at timestamptz NOT NULL, assessment jsonb NOT NULL, \
           status text NOT NULL DEFAULT 'Requested', decided_by text, decided_at timestamptz, decision_note text, ended_at timestamptz, end_notified_at timestamptz) ON COMMIT DROP;
         CREATE TEMP TABLE row_share_rows (share_id uuid NOT NULL REFERENCES row_shares(id) ON DELETE CASCADE, grantee text NOT NULL, app_slug text NOT NULL, \
           table_id text NOT NULL, record_id text NOT NULL, PRIMARY KEY (share_id, record_id)) ON COMMIT DROP;",
    )
    .expect("temporary tables");
}

#[test]
fn a_share_is_live_from_its_approval_to_its_date_and_the_lookup_follows_it() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    share_shapes(&mut tx);
    let (v1, none) = (json!({"a": 1}), json!({}));
    records::insert(&mut tx, &new("r1", &v1, &none)).unwrap();
    records::insert(&mut tx, &new("r2", &v1, &none)).unwrap();
    let id = uuid::Uuid::new_v4();
    let (ids, fields, assessment) = (vec!["r1".to_string()], vec!["a".to_string(), "b".to_string()], json!({}));
    shares::insert(
        &mut tx,
        &shares::NewShare { id, dataset_id: "d", app_slug: "app", table_id: "t1", records: &ids, grantee: "Bo@x.edu", access: "write", fields: &fields, kind: "beyond", categories: &[], justification: "why", requested_by: "Ann@x.edu", expires_at: "2099-01-01T00:00:00Z", assessment: &assessment },
    )
    .unwrap();
    let live = |tx: &mut Transaction<'_>, needs: &[&str]| -> Vec<String> {
        let sql = format!("SELECT id FROM dataset_records WHERE {}", shares::live_sql("id", "$1", "$2", "$3", "$4::text[]"));
        let needs: Vec<String> = needs.iter().map(|n| n.to_string()).collect();
        tx.query(&sql, &[&"bo@x.edu", &"app", &"t1", &needs]).unwrap().iter().map(|r| r.get(0)).collect()
    };
    // A request opens nothing, and is stored in lower case.
    assert!(live(&mut tx, &[]).is_empty() && !shares::has_live(&mut tx, "bo@x.edu", "app", "t1").unwrap());
    let share = shares::get(&mut tx, id).unwrap().unwrap();
    assert_eq!((share.grantee.as_str(), share.requested_by.as_str(), share.status.as_str()), ("bo@x.edu", "ann@x.edu", "Requested"));
    assert!(shares::approve(&mut tx, &share, "Cy@x.edu", "ok").unwrap());
    assert!(!shares::approve(&mut tx, &share, "Cy@x.edu", "ok").unwrap(), "a decided request is decided once");
    // Approved: the named row, for a statement that reads only the named fields, and for no other row.
    assert_eq!(live(&mut tx, &[]), ["r1"]);
    assert_eq!(live(&mut tx, &["a", "b"]), ["r1"]);
    assert!(live(&mut tx, &["a", "c"]).is_empty(), "a field the share does not name closes the row to that statement");
    assert!(shares::has_live(&mut tx, "bo@x.edu", "app", "t1").unwrap() && !shares::has_live(&mut tx, "bo@x.edu", "app", "t2").unwrap());
    let covers = shares::covers(&mut tx, "bo@x.edu", "app", &["r1".to_string(), "r2".to_string()]).unwrap();
    assert_eq!(covers, [shares::Cover { record_id: "r1".into(), write: true, fields: fields.clone() }]);
    assert_eq!(shares::list(&mut tx, "d", shares::Which::Live, Some("r1"), 10).unwrap().len(), 1);
    assert!(shares::list(&mut tx, "d", shares::Which::Live, Some("r2"), 10).unwrap().is_empty());
    // Past its date the lookup closes with nothing run, and the job finds it.
    tx.execute("UPDATE row_shares SET expires_at = NOW() - interval '1 minute' WHERE id = $1", &[&id]).unwrap();
    assert!(live(&mut tx, &[]).is_empty() && !shares::has_live(&mut tx, "bo@x.edu", "app", "t1").unwrap());
    assert!(shares::covers(&mut tx, "bo@x.edu", "app", &["r1".to_string()]).unwrap().is_empty());
    assert!(shares::list(&mut tx, "d", shares::Which::Live, None, 10).unwrap().is_empty());
    assert_eq!(shares::due(&mut tx, "2099-06-01T00:00:00Z", 10).unwrap(), [id]);
    assert!(shares::end(&mut tx, id, "Ended", None, "date").unwrap());
    assert!(!shares::end(&mut tx, id, "Ended", None, "date").unwrap(), "a share ends once");
    assert_eq!(tx.query_one("SELECT count(*) FROM row_share_rows", &[]).unwrap().get::<_, i64>(0), 0);
    assert_eq!(shares::unnotified(&mut tx, 10).unwrap().len(), 1);
    shares::mark_notified(&mut tx, id).unwrap();
    assert!(shares::unnotified(&mut tx, 10).unwrap().is_empty());
}

#[test]
fn audience_rows_follow_the_record_and_a_unit_waits_until_it_is_accepted() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    tx.execute("INSERT INTO datasets (id, app_slug, table_id) VALUES ('ds', 'app', 't1')", &[]).unwrap();
    let unit = uuid::Uuid::from_u128(5);
    let spec = audience::AudienceSpec::from_json(&json!([{ "field": "who", "grants": "read", "fields": ["a"], "unit_acceptance": true }])).unwrap();
    let none = json!({});
    for id in ["r1", "r2"] {
        records::insert(&mut tx, &new(id, &json!({ "a": 1 }), &none)).unwrap();
    }
    let me = vec!["ann@x.edu".to_string(), unit.to_string()];
    let ids = vec!["r1".to_string(), "r2".to_string()];

    // A person is read at once. A unit waits.
    audience::write_with(&mut tx, Some(&spec), "app", "t1", "r1", &json!({ "who": ["Ann@X.edu", unit.to_string()] })).unwrap();
    audience::write_with(&mut tx, Some(&spec), "app", "t1", "r2", &json!({ "who": "bob@x.edu" })).unwrap();
    assert_eq!(audience::named_in(&mut tx, "app", &ids, &me).unwrap(), vec![("r1".to_string(), "who".to_string(), "t1".to_string())], "the person, and not the unit that waits");
    let waiting = audience::waiting(&mut tx, "app", "t1", 10).unwrap();
    assert_eq!(waiting, vec![audience::Waiting { record_id: "r1".into(), field: "who".into(), unit }]);
    assert!(audience::names_unit(&mut tx, "app", "t1", "r1", unit).unwrap() && !audience::names_unit(&mut tx, "app", "t1", "r2", unit).unwrap());

    // The unit is accepted once. A later write that keeps the name keeps the acceptance, and a name that is gone loses its row.
    assert_eq!(audience::waiting_fields(&mut tx, "r1", unit).unwrap(), vec!["who".to_string()]);
    assert_eq!(audience::accept(&mut tx, "r1", unit, "Sam@X.edu").unwrap(), 1);
    assert_eq!(audience::accept(&mut tx, "r1", unit, "sam@x.edu").unwrap(), 0, "nothing waits any more");
    audience::write_with(&mut tx, Some(&spec), "app", "t1", "r1", &json!({ "who": [unit.to_string()] })).unwrap();
    let found = audience::named_in(&mut tx, "app", &ids, &me).unwrap();
    assert_eq!(found.len(), 1, "the unit is read now, and ann is gone: {found:?}");
    let by: String = tx.query_one("SELECT accepted_by FROM record_audience WHERE record_id = 'r1' AND principal = $1", &[&unit.to_string()]).unwrap().get(0);
    assert_eq!(by, "sam@x.edu");
    audience::write_with(&mut tx, Some(&spec), "app", "t1", "r1", &json!({ "who": unit.to_string() })).unwrap();
    audience::write_with(&mut tx, None, "app", "t1", "r2", &json!({ "who": "bob@x.edu" })).unwrap();
    assert!(audience::named_in(&mut tx, "app", &ids, &me).unwrap().iter().all(|(r, _, _)| r == "r1"), "a table with no policy writes no rows");

    // Declaring a policy rebuilds the rows of the live records, and taking it away removes them.
    tx.execute("UPDATE dataset_records SET data = '{\"who\": \"cat@x.edu\"}' WHERE id = 'r2'", &[]).unwrap();
    assert_eq!(audience::declare(&mut tx, "app", "t1", Some(&spec)).unwrap(), 1);
    assert_eq!(audience::spec_for(&mut tx, "app", "t1").unwrap(), Some(spec.clone()));
    assert_eq!(audience::named_in(&mut tx, "app", &ids, &["cat@x.edu".to_string()]).unwrap().len(), 1);
    assert_eq!(audience::declare(&mut tx, "app", "t1", None).unwrap(), 0);
    assert_eq!(tx.query_one("SELECT count(*) FROM record_audience", &[]).unwrap().get::<_, i64>(0), 0);
    assert_eq!(audience::spec_for(&mut tx, "app", "t1").unwrap(), None);

    // The statement the read adds names the principals, the fields and the app, and reads only accepted rows.
    let sql = audience::set_sql("$1", "$2", "$3::text[]", "$4::text[]");
    assert!(sql.contains("ra.accepted") && sql.contains("ra.principal = ANY($3::text[])"));
    assert!(audience::probe_sql("r.id", "$1", "$2", "$3", "$4").contains("ra.record_id = r.id"));
    audience::delete_for_records(&mut tx, &ids).unwrap();
}

// ---------------------------------------------------------------------------------------------------------------------
// Bulk writes phase 2: save_batch
// ---------------------------------------------------------------------------------------------------------------------

fn ctid(tx: &mut Transaction<'_>, table: &str, where_: &str) -> String {
    tx.query_one(&format!("SELECT ctid::text FROM {table} WHERE {where_}"), &[]).unwrap().get(0)
}

fn index_row(field: &str, n: f64) -> index::IndexRow {
    index::IndexRow { field: field.into(), ord: 0, num: Some(n), txt: None, ts: None }
}

fn seed_three(tx: &mut Transaction<'_>) {
    let none = json!({});
    for (id, n) in [("r1", 1), ("r2", 2), ("r3", 3)] {
        records::insert(tx, &new(id, &json!({ "a": n, "b": n }), &none)).unwrap();
    }
}

#[test]
fn a_batch_writes_every_row_it_names_raises_their_versions_and_reports_the_rows_it_could_not_write() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    seed_three(&mut tx);
    // r3 is trashed after the caller read it. r2 moved to version 2 after the caller read version 1.
    records::soft_delete(&mut tx, "app", "r3", None, "ann", None).unwrap();
    records::save_data(&mut tx, "app", "r2", &json!({ "a": 2, "b": 2 }), "t1").unwrap();
    let (o, n1, n2, n3) = (json!({ "a": 1, "b": 1 }), json!({ "a": 10, "b": 1 }), json!({ "a": 20, "b": 2 }), json!({ "a": 30, "b": 3 }));
    let edits = [
        records::Edit { id: "r1", version: 1, old: &o, new: &n1 },
        records::Edit { id: "r2", version: 1, old: &o, new: &n2 },
        records::Edit { id: "r3", version: 1, old: &o, new: &n3 },
    ];
    let none = records::IndexEdit::default();
    let saved = records::save_batch(&mut tx, &records::Batch { app_slug: "app", table_id: "t1", edits: &edits, index: &none, bump_version: true, specs: true }).unwrap();
    assert_eq!(saved.versions, vec![("r1".to_string(), 2)]);
    assert_eq!(saved.stale, vec!["r2".to_string(), "r3".to_string()], "a version that moved, and a trashed row, are not written and are reported");
    assert_eq!(records::live_for_update(&mut tx, "app", "r1").unwrap(), Some((n1, 2)));
    assert_eq!(records::live_for_update(&mut tx, "app", "r2").unwrap(), Some((json!({ "a": 2, "b": 2 }), 2)), "a stale row keeps what it held");
    let kept: serde_json::Value = tx.query_one("SELECT data FROM dataset_records WHERE id = 'r3'", &[]).unwrap().get(0);
    assert_eq!(kept, json!({ "a": 3, "b": 3 }));
}

#[test]
fn a_batch_can_leave_versions_alone_as_a_recalculation_does() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    seed_three(&mut tx);
    let (o, n) = (json!({ "a": 1, "b": 1 }), json!({ "a": 9, "b": 1 }));
    let edits = [records::Edit { id: "r1", version: 1, old: &o, new: &n }];
    let none = records::IndexEdit::default();
    let saved = records::save_batch(&mut tx, &records::Batch { app_slug: "app", table_id: "t1", edits: &edits, index: &none, bump_version: false, specs: false }).unwrap();
    assert_eq!(saved.versions, vec![("r1".to_string(), 1)]);
    assert_eq!(records::live_for_update(&mut tx, "app", "r1").unwrap(), Some((n, 1)));
}

#[test]
fn a_batch_rewrites_index_rows_only_for_the_fields_it_is_told_changed() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    seed_three(&mut tx);
    let first: Vec<(String, index::IndexRow)> = ["r1", "r2"].iter().flat_map(|r| [(r.to_string(), index_row("a", 1.0)), (r.to_string(), index_row("b", 1.0))]).collect();
    index::insert_rows(&mut tx, "app", "t1", &first).unwrap();
    let (b_before, a_before) = (ctid(&mut tx, "record_index", "record_id = 'r1' AND field = 'b'"), ctid(&mut tx, "record_index", "record_id = 'r1' AND field = 'a'"));
    let (o, n) = (json!({ "a": 1, "b": 1 }), json!({ "a": 7, "b": 1 }));
    let edits = [records::Edit { id: "r1", version: 1, old: &o, new: &n }, records::Edit { id: "r2", version: 1, old: &o, new: &n }];
    let edit = records::IndexEdit {
        clear: vec![("r1".into(), "a".into()), ("r2".into(), "a".into())],
        rows: vec![("r1".into(), index_row("a", 7.0)), ("r2".into(), index_row("a", 7.0))],
    };
    records::save_batch(&mut tx, &records::Batch { app_slug: "app", table_id: "t1", edits: &edits, index: &edit, bump_version: true, specs: true }).unwrap();
    assert_eq!(ctid(&mut tx, "record_index", "record_id = 'r1' AND field = 'b'"), b_before, "the index row of a field that did not change is not written");
    assert_ne!(ctid(&mut tx, "record_index", "record_id = 'r1' AND field = 'a'"), a_before);
    let sevens: i64 = tx.query_one("SELECT count(*) FROM record_index WHERE field = 'a' AND num = 7", &[]).unwrap().get(0);
    assert_eq!(sevens, 2);
    let all: i64 = tx.query_one("SELECT count(*) FROM record_index", &[]).unwrap().get(0);
    assert_eq!(all, 4, "no row is added or lost");
}

#[test]
fn a_batch_moves_keys_and_audience_rows_only_for_rows_whose_key_or_names_changed() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    tx.execute(
        "INSERT INTO datasets (id, app_slug, table_id, key_spec, audience_spec) VALUES ('ds', 'app', 't1', '{\"fields\":[\"a\"],\"case_fold\":true}', \
         '[{\"field\":\"who\",\"grants\":\"read\",\"fields\":[\"a\"],\"unit_acceptance\":false}]')",
        &[],
    )
    .unwrap();
    let none = json!({});
    let (d1, d2, d3) = (json!({ "a": "K1", "who": "ann@x.edu" }), json!({ "a": "K2", "who": "bob@x.edu" }), json!({ "a": "K3", "who": "cat@x.edu" }));
    for (id, d) in [("r1", &d1), ("r2", &d2), ("r3", &d3)] {
        records::insert(&mut tx, &new(id, d, &none)).unwrap();
    }
    let key = keys::KeySpec { fields: vec!["a".into()], case_fold: true };
    let spec = audience::AudienceSpec::from_json(&json!([{ "field": "who", "grants": "read", "fields": ["a"], "unit_acceptance": false }])).unwrap();
    for (id, d) in [("r1", &d1), ("r2", &d2), ("r3", &d3)] {
        keys::write_with(&mut tx, Some(&key), "app", "t1", id, d).unwrap();
        audience::write_with(&mut tx, Some(&spec), "app", "t1", id, d).unwrap();
    }
    let (k2, a2) = (ctid(&mut tx, "record_keys", "record_id = 'r2'"), ctid(&mut tx, "record_audience", "record_id = 'r2'"));
    // r1 changes its key and its names. r2 changes a field that is neither. r3 loses its key.
    let (n1, n2, n3) = (json!({ "a": "Z1", "who": "dan@x.edu" }), json!({ "a": "K2", "who": "bob@x.edu", "other": 1 }), json!({ "who": "cat@x.edu" }));
    let edits = [
        records::Edit { id: "r1", version: 1, old: &d1, new: &n1 },
        records::Edit { id: "r2", version: 1, old: &d2, new: &n2 },
        records::Edit { id: "r3", version: 1, old: &d3, new: &n3 },
    ];
    let idx = records::IndexEdit::default();
    records::save_batch(&mut tx, &records::Batch { app_slug: "app", table_id: "t1", edits: &edits, index: &idx, bump_version: true, specs: true }).unwrap();
    assert_eq!(keys::find(&mut tx, "app", "t1", "z1").unwrap(), Some("r1".to_string()));
    assert_eq!(keys::find(&mut tx, "app", "t1", "k1").unwrap(), None);
    assert_eq!(keys::find(&mut tx, "app", "t1", "a2").unwrap(), None, "a row that lost its key holds none");
    assert_eq!(ctid(&mut tx, "record_keys", "record_id = 'r2'"), k2, "a key that did not change is not written");
    assert_eq!(ctid(&mut tx, "record_audience", "record_id = 'r2'"), a2, "audience rows of a row whose names did not change are not written");
    let r1: Vec<String> = tx.query("SELECT principal FROM record_audience WHERE record_id = 'r1' ORDER BY principal", &[]).unwrap().iter().map(|r| r.get(0)).collect();
    assert_eq!(r1, vec!["dan@x.edu".to_string()]);

    // A key another row holds is the same refusal a single write gives.
    let t1 = json!({ "a": "z1" });
    let edits = [records::Edit { id: "r3", version: 2, old: &n3, new: &t1 }];
    let err = records::save_batch(&mut tx, &records::Batch { app_slug: "app", table_id: "t1", edits: &edits, index: &idx, bump_version: true, specs: true }).unwrap_err();
    assert!(keys::is_taken(&err), "a taken key is refused: {err}");
}

#[test]
fn a_batch_inserts_rows_with_their_index_rows_keys_and_audience() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    shapes(&mut tx);
    tx.execute(
        "INSERT INTO datasets (id, app_slug, table_id, key_spec, audience_spec) VALUES ('ds', 'app', 't1', '{\"fields\":[\"a\"],\"case_fold\":false}', \
         '[{\"field\":\"who\",\"grants\":\"read\",\"fields\":[\"a\"],\"unit_acceptance\":false}]')",
        &[],
    )
    .unwrap();
    let none = json!({});
    let (d1, d2) = (json!({ "a": "K1", "who": "ann@x.edu" }), json!({ "a": "K2", "who": "bob@x.edu" }));
    let rows = [new("r1", &d1, &none), new("r2", &d2, &none)];
    let idx = vec![("r1".to_string(), index_row("a", 1.0)), ("r2".to_string(), index_row("a", 2.0))];
    records::insert_batch(&mut tx, "app", "t1", &rows, &idx, true).unwrap();
    let n: i64 = tx.query_one("SELECT count(*) FROM dataset_records WHERE version = 1 AND table_id = 't1'", &[]).unwrap().get(0);
    assert_eq!(n, 2);
    assert_eq!(keys::find(&mut tx, "app", "t1", "K2").unwrap(), Some("r2".to_string()));
    let (i, a): (i64, i64) = (
        tx.query_one("SELECT count(*) FROM record_index", &[]).unwrap().get(0),
        tx.query_one("SELECT count(*) FROM record_audience", &[]).unwrap().get(0),
    );
    assert_eq!((i, a), (2, 2));
}

// Bulk writes phase 3: paging and the stored flag.

fn rows_for_paging(tx: &mut Transaction<'_>, n: i64) {
    shapes(tx);
    tx.execute(
        "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, table_id, created_at) \
         SELECT 'r' || lpad(g::text, 4, '0'), 'app', jsonb_build_object('n', g, 'note', CASE WHEN g % 3 = 0 THEN 'x' ELSE '' END), '{}', false, 't1', TIMESTAMPTZ '2026-01-01 00:00:00+00' + (g / 2) * interval '1 second' \
         FROM generate_series(1, $1::bigint) g",
        &[&n],
    )
    .unwrap();
}

#[test]
fn a_page_follows_the_cursor_in_creation_order_with_or_without_a_lock() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    rows_for_paging(&mut tx, 10);
    tx.execute("UPDATE dataset_records SET deleted_at = NOW() WHERE id = 'r0004'", &[]).unwrap();
    for locked in [false, true] {
        let page = |tx: &mut Transaction<'_>, after: Option<(&str, &str)>, n: i64| {
            if locked { records::page_after_locked(tx, "app", "t1", after, n) } else { records::page_after(tx, "app", "t1", after, n) }.unwrap()
        };
        let first = page(&mut tx, None, 4);
        assert_eq!(first.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["r0001", "r0002", "r0003", "r0005"], "a trashed row is not paged");
        let last = first.last().unwrap();
        let next = page(&mut tx, Some((last.created_at.as_str(), last.id.as_str())), 4);
        assert_eq!(next.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["r0006", "r0007", "r0008", "r0009"]);
        let last = next.last().unwrap();
        let end = page(&mut tx, Some((last.created_at.as_str(), last.id.as_str())), 4);
        assert_eq!(end.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["r0010"]);
    }
    assert_eq!(records::count_live(&mut tx, "app", "t1").unwrap(), 9);
}

fn flags(tx: &mut Transaction<'_>) -> Vec<(String, bool)> {
    tx.query("SELECT id, is_ferpa_sensitive FROM dataset_records ORDER BY id", &[]).unwrap().iter().map(|r| (r.get(0), r.get(1))).collect()
}

#[test]
fn a_flag_page_sets_each_row_from_its_values_its_tags_and_the_floor_and_can_lower_a_flag() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    rows_for_paging(&mut tx, 9);
    let (note, none): (Vec<String>, Vec<String>) = (vec!["note".to_string()], Vec::new());
    // A row that holds a value in a sensitive field is raised. Rows 3, 6 and 9 hold one.
    let mut cursor: Option<(String, String)> = None;
    let (mut read, mut changed) = (0, 0);
    loop {
        let p = records::reflag_page(&mut tx, "app", "t1", &note, &none, cursor.as_ref().map(|(a, b)| (a.as_str(), b.as_str())), 4).unwrap();
        (read, changed) = (read + p.read, changed + p.changed);
        if p.read < 4 {
            break;
        }
        cursor = p.last;
    }
    assert_eq!((read, changed), (9, 3), "every row is read once and three flags are raised");
    let raised: Vec<String> = flags(&mut tx).into_iter().filter(|(_, f)| *f).map(|(id, _)| id).collect();
    assert_eq!(raised, ["r0003", "r0006", "r0009"]);
    // A second pass changes nothing.
    assert_eq!(records::reflag_page(&mut tx, "app", "t1", &note, &none, None, 100).unwrap().changed, 0);

    // A tag in a protected category raises its row, and a floor raises every row.
    tx.execute("UPDATE dataset_records SET tags = ARRAY['phi'] WHERE id = 'r0001'", &[]).unwrap();
    let keep = vec!["phi".to_string()];
    assert_eq!(records::reflag_page(&mut tx, "app", "t1", &note, &keep, None, 100).unwrap().changed, 1);
    tx.execute("INSERT INTO datasets (id, app_slug, table_id, label_floor) VALUES ('d1', 'app', 't1', ARRAY['phi'])", &[]).unwrap();
    assert_eq!(records::reflag_page(&mut tx, "app", "t1", &note, &keep, None, 100).unwrap().changed, 5, "the other five rows");
    assert!(flags(&mut tx).iter().all(|(_, f)| *f));

    // The label comes off. Every flag is set again, and a flag no rule holds is lowered.
    tx.execute("UPDATE datasets SET label_floor = '{}'", &[]).unwrap();
    tx.execute("UPDATE dataset_records SET tags = '{}'", &[]).unwrap();
    assert_eq!(records::reflag_page(&mut tx, "app", "t1", &none, &keep, None, 100).unwrap().changed, 9);
    assert!(flags(&mut tx).iter().all(|(_, f)| !*f));
    // Another table of the same app is left alone.
    tx.execute("INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, table_id) VALUES ('other', 'app', '{}', '{}', true, 't2')", &[]).unwrap();
    assert_eq!(records::reflag_page(&mut tx, "app", "t1", &none, &none, None, 100).unwrap().changed, 0);
    assert!(flags(&mut tx).iter().any(|(id, f)| id == "other" && *f));
}

#[test]
fn trashed_rows_are_set_too_a_few_at_a_time_and_each_is_visited_once() {
    let mut c = Client::connect(&url(), NoTls).expect("the test server");
    let mut tx = c.transaction().unwrap();
    rows_for_paging(&mut tx, 9);
    tx.execute("UPDATE dataset_records SET deleted_at = NOW()", &[]).unwrap();
    let note = vec!["note".to_string()];
    let none: Vec<String> = Vec::new();
    let mut done = Vec::new();
    loop {
        let n = records::reflag_trashed(&mut tx, "app", "t1", &note, &none, 2).unwrap();
        if n == 0 {
            break;
        }
        done.push(n);
    }
    assert_eq!(done, [2, 1], "the three rows that hold a value are raised, two and then one");
    assert_eq!(flags(&mut tx).iter().filter(|(_, f)| *f).count(), 3);
    assert_eq!(records::reflag_page(&mut tx, "app", "t1", &note, &none, None, 100).unwrap().read, 0, "the live page reads no trashed row");
}
