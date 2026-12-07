//! Bulk writes phase 4: the writer guard asks about connections first.
//!
//! The guard (migration 0101, reordered by 0128) must refuse every change to a connected dataset exactly as before. It must also cost
//! little on an app that has no connection, since every bulk write passes through it.

mod common;

use common::TestDb;

const CONNECT: &str = "INSERT INTO connections (id, name, kind, config, dataset_app, dataset_table, key_field, column_map, sensitivity, created_by)
    VALUES (gen_random_uuid(), 'phase4-guard', 'file', '{}', 'wired', 't', 'k', '{}', 'internal', 'test')";

fn seed(c: &mut postgres::Client, app: &str, n: i32) {
    c.execute(
        "INSERT INTO dataset_records (id, app_slug, table_id, data) SELECT $1 || g, $1, 't', jsonb_build_object('n', g) FROM generate_series(1, $2) g",
        &[&app, &n],
    )
    .unwrap();
}

fn refused(r: Result<u64, postgres::Error>) -> bool {
    matches!(r, Err(e) if e.code().map(|c| c.code()) == Some("P0409"))
}

#[test]
fn the_guard_still_refuses_every_change_to_a_connected_dataset() {
    let db = TestDb::new();
    db.run(|c| {
        c.batch_execute(CONNECT).unwrap();
        // The sync is the writer.
        c.batch_execute("BEGIN; SET LOCAL scaffoldry.sync_writer = 'on';").unwrap();
        seed(c, "wired", 3);
        c.batch_execute("COMMIT").unwrap();
        seed(c, "free", 3);

        assert!(refused(c.execute("INSERT INTO dataset_records (id, app_slug) VALUES ('x1', 'wired')", &[])), "insert");
        assert!(refused(c.execute("UPDATE dataset_records SET data = '{\"z\":1}' WHERE app_slug = 'wired'", &[])), "update data");
        assert!(refused(c.execute("UPDATE dataset_records SET deleted_at = now() WHERE app_slug = 'wired'", &[])), "trash");
        assert!(refused(c.execute("DELETE FROM dataset_records WHERE app_slug = 'wired'", &[])), "delete");

        // A statement that touches both kinds of app is refused as a whole.
        assert!(refused(c.execute("UPDATE dataset_records SET data = data || '{\"z\":1}'", &[])), "mixed");
        assert_eq!(c.query_one("SELECT count(*) FROM dataset_records WHERE data ? 'z'", &[]).unwrap().get::<_, i64>(0), 0);

        // An app with no connection is free, and a change that leaves data and trash flag alone is allowed on a connected one.
        assert_eq!(c.execute("UPDATE dataset_records SET data = data || '{\"z\":1}' WHERE app_slug = 'free'", &[]).unwrap(), 3);
        assert_eq!(c.execute("UPDATE dataset_records SET version = version + 1 WHERE app_slug = 'wired'", &[]).unwrap(), 3);
        assert_eq!(c.execute("DELETE FROM dataset_records WHERE app_slug = 'free'", &[]).unwrap(), 3);

        // The sync may change its own dataset.
        c.batch_execute("BEGIN; SET LOCAL scaffoldry.sync_writer = 'on';").unwrap();
        assert_eq!(c.execute("UPDATE dataset_records SET data = '{\"s\":1}' WHERE app_slug = 'wired'", &[]).unwrap(), 3);
        assert_eq!(c.execute("DELETE FROM dataset_records WHERE app_slug = 'wired'", &[]).unwrap(), 3);
        c.batch_execute("COMMIT").unwrap();
    });
}

/// The time the guard took, in milliseconds, from the plan of an update of `n` rows.
fn guard_share(c: &mut postgres::Client) -> (f64, f64) {
    let rows = c
        .query("EXPLAIN (ANALYZE, FORMAT JSON) UPDATE dataset_records SET data = data || '{\"k\":1}' WHERE app_slug = 'free'", &[])
        .unwrap();
    let plan: serde_json::Value = rows[0].get(0);
    let top = &plan[0];
    let exec = top["Execution Time"].as_f64().unwrap();
    let guard = top["Triggers"].as_array().unwrap().iter().filter(|t| t["Trigger Name"] == "guard_dataset_update").map(|t| t["Time"].as_f64().unwrap()).sum();
    (guard, exec)
}

#[test]
fn the_guard_costs_little_on_an_app_without_a_connection() {
    let db = TestDb::new();
    db.run(|c| {
        c.batch_execute(CONNECT).unwrap();
        seed(c, "free", 20_000);
        let (guard, exec) = guard_share(c);
        println!("guard {guard:.1} ms of {exec:.1} ms");
        assert!(guard * 10.0 < exec, "the guard took {guard:.1} ms of an update of {exec:.1} ms");
    });
}
