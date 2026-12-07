//! Bulk writes phase 4: a bulk job sizes its batches by time, and empties the search index's pending list between batches.
//!
//! Measured at 300,000 rows: a batch of 1,000 rows took 120 ms, and one batch in six took 500 ms or more. Every one of the slow batches
//! held the moment the pending list of the GIN index on `search` was emptied (the database empties it inside the write that makes it
//! longer than 4 MB), and no other batch did. A job that empties the list itself, between two batches, takes that time out of every
//! batch. The size of a batch follows the time it took, so a slow runner or a heavy row gets a smaller batch, and a batch's lock and its
//! length stay bounded.

mod common;

use scaffoldry_server::pace::{Pace, SearchList, BATCH_TARGET};
use std::time::Duration;

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

/// A pace at its full size, as a job is after a few quick batches.
fn full(rows: i64) -> Pace {
    let mut pace = Pace::new(rows);
    while pace.rows() < rows {
        let n = pace.rows();
        pace.took(n, ms(1));
    }
    pace
}

/// On CI the first page of a conversion resumed after a restart took 1,034, 1,140 and 1,057 ms in three runs, and the pages after it 60
/// to 80 ms. A job's first batch has no time to be sized by, and it meets a cold cache. So it begins at a quarter of its size.
#[test]
fn a_job_begins_at_a_quarter_of_its_size_and_grows_to_it() {
    let mut pace = Pace::new(500);
    assert_eq!(pace.rows(), 125, "the first batch is a quarter of the size");
    let mut sizes = vec![pace.rows()];
    while pace.rows() < 500 {
        let n = pace.rows();
        pace.took(n, ms(10));
        sizes.push(pace.rows());
    }
    assert_eq!(sizes, vec![125, 156, 195, 243, 303, 378, 472, 500], "a quarter more after each quick batch, up to the size");
    assert_eq!(Pace::new(3).rows(), 1, "a quarter of three rows is one row");
}

#[test]
fn a_batch_that_was_quick_keeps_its_size() {
    let mut pace = full(500);
    assert_eq!(pace.rows(), 500);
    pace.took(500, ms(100));
    assert_eq!(pace.rows(), 500, "a batch can be smaller than the size it began with, and never larger");
}

#[test]
fn a_slow_batch_makes_the_next_one_smaller_in_proportion_and_by_half_at_most() {
    let mut pace = full(500);
    pace.took(500, BATCH_TARGET * 4 / 3);
    assert_eq!(pace.rows(), 375, "a third too slow: a quarter fewer rows");
    pace.took(375, BATCH_TARGET * 10);
    assert_eq!(pace.rows(), 187, "ten times too slow: half, and not the tenth");
}

#[test]
fn a_size_comes_back_by_a_quarter_at_a_time_and_stops_where_it_began() {
    let mut pace = full(400);
    pace.took(400, BATCH_TARGET * 8);
    pace.took(pace.rows(), BATCH_TARGET * 8);
    assert_eq!(pace.rows(), 100);
    pace.took(100, ms(10));
    assert_eq!(pace.rows(), 125);
    for _ in 0..20 {
        let rows = pace.rows();
        pace.took(rows, ms(10));
    }
    assert_eq!(pace.rows(), 400, "it never grows past the size the job began with");
}

#[test]
fn a_size_never_falls_below_a_sixteenth_of_where_it_began_or_one_row() {
    let mut pace = Pace::new(500);
    for _ in 0..20 {
        let rows = pace.rows();
        pace.took(rows, BATCH_TARGET * 100);
    }
    assert_eq!(pace.rows(), 31);
    let mut tiny = Pace::new(3);
    for _ in 0..5 {
        let rows = tiny.rows();
        tiny.took(rows, BATCH_TARGET * 100);
    }
    assert_eq!(tiny.rows(), 1, "a job told to take three rows at a time takes one row at least");
}

#[test]
fn a_last_page_that_came_back_short_says_nothing_about_the_speed() {
    let mut pace = full(500);
    pace.took(12, BATCH_TARGET * 50);
    assert_eq!(pace.rows(), 500);
}

#[test]
fn a_runner_that_takes_four_milliseconds_a_row_gets_batches_inside_the_target() {
    let mut pace = Pace::new(1_000);
    let mut last = Duration::ZERO;
    for _ in 0..12 {
        let rows = pace.rows();
        last = ms(4) * rows as u32;
        pace.took(rows, last);
    }
    assert!(last <= BATCH_TARGET * 5 / 4, "the twelfth batch took {last:?}, the target is {BATCH_TARGET:?}");
    assert!(pace.rows() >= 31, "and it did not shrink to nothing: {} rows", pace.rows());
}

#[test]
fn the_target_is_a_quarter_of_a_second() {
    assert_eq!(BATCH_TARGET, ms(250));
}

#[test]
fn the_search_list_is_due_after_enough_rows_and_then_starts_again() {
    let list = SearchList::new(4_000);
    assert!(!list.wrote(3_999));
    assert!(list.wrote(1), "4,000 rows since the last time");
    assert!(!list.wrote(1), "the count started again");
    assert!(list.wrote(5_000), "a page larger than the whole count is due at once");
}

#[test]
fn emptying_the_search_list_leaves_no_entry_pending() {
    let db = common::TestDb::new();
    db.run(|c| {
        // A list as long as the table, so the database does not empty it by itself.
        common::long_search_list(c);
        c.execute(
            "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, table_id) \
             SELECT 'pace-' || g, 'pace', jsonb_build_object('_table_id', 't1', 'n', g, 'word', 'w' || g), '{}'::jsonb, false, 't1' FROM generate_series(1, 2000) g",
            &[],
        )
        .unwrap();
        assert!(common::pending_rows(c) > 0, "the rows are in the pending list");
    });
    let repo = scaffoldry_server::repository::PostgresRepository::connect(None).expect("database");
    repo.clean_search_list().expect("the list is emptied");
    db.run(|c| assert_eq!(common::pending_rows(c), 0, "nothing is pending now"));
}
