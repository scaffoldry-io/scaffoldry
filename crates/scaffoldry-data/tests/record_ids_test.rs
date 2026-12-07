//! Bulk writes phase 4: the ids that bulk jobs give new records.
//!
//! A random id puts each insert on a random page of the primary key, of every table that holds the id, and of the heap that
//! a job walking the table by id reads. A million imported rows made a walk by id read the whole table at random. The id carries
//! the time it was made first, so ids made one after another sort one after another. It carries 80 random bits after that,
//! so it cannot be guessed and two makers never meet.

use scaffoldry_data::records::new_record_id;
use std::collections::HashSet;
use std::time::Duration;

#[test]
fn an_id_has_the_shape_the_column_holds() {
    let id = new_record_id();
    assert!(id.starts_with("rec_"), "{id}");
    assert!(id.len() <= 64, "the column is VARCHAR(64): {id}");
    assert!(id[4..].chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "lower-case hexadecimal after the prefix: {id}");
}

#[test]
fn ids_made_later_sort_later() {
    let mut last = new_record_id();
    for _ in 0..50 {
        std::thread::sleep(Duration::from_millis(2));
        let next = new_record_id();
        assert!(next > last, "{next} should sort after {last}");
        last = next;
    }
}

#[test]
fn a_million_ids_are_all_different() {
    let ids: HashSet<String> = (0..1_000_000).map(|_| new_record_id()).collect();
    assert_eq!(ids.len(), 1_000_000);
}

#[test]
fn the_random_part_is_not_the_time_or_a_count() {
    // Within one millisecond the ids differ, and their random parts are not in order.
    let ids: Vec<String> = (0..2_000).map(|_| new_record_id()).collect();
    let randoms: Vec<&str> = ids.iter().map(|i| &i[16..]).collect();
    let ascending = randoms.windows(2).filter(|w| w[0] < w[1]).count();
    assert!((700..1300).contains(&ascending), "the random parts should not be a sequence: {ascending} of {}", randoms.len() - 1);
}
