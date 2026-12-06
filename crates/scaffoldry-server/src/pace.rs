//! Bulk writes phase 4: how long a batch of a bulk job may be, and what a job does between two batches.
//!
//! A batch of a bulk job took over a second at a million rows. The cause was not a row lock held against a person's write: the database
//! logged no wait on a row lock of 50 ms or more during a recalculation at 300,000 rows. Two things are here.
//!
//! The pending list of the GIN index on `search`. Every write of a row adds entries to a list that the database empties when it is
//! longer than 4 MB (`gin_pending_list_limit`). The write that makes the list too long empties it, inside its own transaction.
//! At 300,000 rows a page of 1,000 rows took 120 ms and one in six took 500 ms or more, and each of 51 slow pages was seen to run while
//! the list shrank. When the job empties the list itself, between two pages, 0 of 300 pages took 400 ms (47 of 300 did before) and the job
//! ran as fast (6,871 rows a second, from 6,790). The job empties the list before it is full, so a person's write is not the one that
//! has to.
//!
//! The speed of the runner. A batch holds the locks of its rows until it commits, so its length is the longest a person's write to one
//! of those rows can wait. A batch of a fixed number of rows takes as long as the runner takes for that many rows. `Pace` sizes the next
//! batch by the time the last one took.

use crate::repository::{PostgresRepository, RepositoryError};
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

/// How long a batch should take. The limit on a batch is a second. A quarter of it leaves room for the runner to be a few times slower
/// than it was when the batch was sized, for the database to wait for its disk, and for a page to hold a row that is larger than the rest.
pub const BATCH_TARGET: Duration = Duration::from_millis(250);

/// How many rows a job writes before it empties the search list. A row adds about 750 bytes to the list (measured on rows of 32 fields),
/// so 4,000 rows are 3 MB of the 4 MB the database allows. A job whose rows are larger than that reaches the limit first, and the
/// database empties the list as it did before: no worse than without this.
pub const SEARCH_LIST_ROWS: i64 = 4_000;

/// The size of a job's next batch, kept so that a batch takes `BATCH_TARGET`. The size the job was given is the most it ever takes. Its
/// first batch is a quarter of that: the first has no time to be sized by, and it meets a cold cache. On CI the first page of a conversion
/// resumed after a restart took over a second three times, and the pages after it 60 to 80 ms. A batch that took longer than the target
/// makes the next one smaller in proportion, by half at most. A quicker one makes it larger by a quarter at most, up to the size the job
/// was given. It is never less than a sixteenth of that, or one row.
pub struct Pace {
    rows: i64,
    start: i64,
    least: i64,
}

impl Pace {
    pub fn new(rows: i64) -> Pace {
        let start = rows.max(1);
        let least = (start / 16).max(1);
        Pace { rows: (start / 4).max(least), start, least }
    }

    /// The number of rows to read for the next batch.
    pub fn rows(&self) -> i64 {
        self.rows
    }

    /// Tells the pace that a batch of `read` rows took `took`, from its first statement to its commit. A batch that came back short is the
    /// last one, and the time of a few rows says nothing about the time of many.
    pub fn took(&mut self, read: i64, took: Duration) {
        if read < self.rows {
            return;
        }
        let ideal = self.rows as u128 * BATCH_TARGET.as_nanos() / took.as_nanos().max(1);
        let (down, up) = (self.rows / 2, (self.rows * 5 / 4).max(self.rows + 1));
        let next = ideal.clamp(down as u128, up as u128) as i64;
        self.rows = next.clamp(self.least, self.start);
    }
}

/// The batches of a job, each timed from its first statement to its commit: the length of time it holds the locks of its rows. The time
/// between two moves of a job's progress also holds the emptying of the search list and the job's own saves, which hold no such lock.
#[derive(Default)]
pub struct Batches {
    count: u64,
    slowest: Duration,
    over_second: u64,
}

impl Batches {
    /// Records one batch that took `took`.
    pub fn record(&mut self, took: Duration) {
        self.count += 1;
        self.slowest = self.slowest.max(took);
        self.over_second += u64::from(took >= Duration::from_secs(1));
    }

    /// The fields a job's result carries, as the walks report them.
    pub fn report(&self) -> serde_json::Value {
        serde_json::json!({
            "batches": self.count,
            "slowest_batch_ms": self.slowest.as_secs_f64() * 1000.0,
            "batches_over_one_second": self.over_second,
        })
    }
}

/// Counts the rows a job has written since the search list was last emptied, for every worker of the job.
pub struct SearchList {
    every: i64,
    since: AtomicI64,
}

impl SearchList {
    pub fn new(every: i64) -> SearchList {
        SearchList { every, since: AtomicI64::new(0) }
    }

    /// Adds `rows`, and says whether the list is due to be emptied. When it says so, the count starts again.
    pub fn wrote(&self, rows: i64) -> bool {
        let mut seen = self.since.load(Ordering::SeqCst);
        loop {
            let total = seen + rows;
            let (next, due) = if total >= self.every { (0, true) } else { (total, false) };
            match self.since.compare_exchange(seen, next, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => return due,
                Err(now) => seen = now,
            }
        }
    }

    /// Call after a batch has committed, with the rows it wrote. Empties the list when it is due. It is the job's own time and no batch's.
    /// A list that cannot be emptied here is emptied by the database, as it was before, so a failure is not the job's.
    pub fn settle(&self, repo: &PostgresRepository, rows: i64) {
        if self.wrote(rows) {
            let _ = repo.clean_search_list();
        }
    }
}

/// Call first in the transaction of a bulk job's batch. The batch commits without waiting for the disk to confirm its write, so its
/// commit does not queue behind a person's commit for the log. Use it only where the batch's own marker is written in the same
/// transaction: a crash that loses the batch then loses the marker too, and the job does the batch again. `SET LOCAL` ends with the
/// transaction, so the pooled connection goes back to the requests with the default.
pub fn async_commit(tx: &mut postgres::Transaction<'_>) -> Result<(), postgres::Error> {
    tx.batch_execute("SET LOCAL synchronous_commit = off")
}

impl PostgresRepository {
    /// The largest id before the first live row of a table, of any table, or `None` when nothing comes before it or the table has no row.
    /// A walk reads its pages in the order of the ids, so a range with no start reads every row of every table whose ids come before its
    /// own, inside its first page. A range that starts after this id starts at the table's first row. The lookup reads what it must once,
    /// before any page, and holds no lock.
    pub fn id_before_table(&self, app: &str, table: &str) -> Result<Option<String>, RepositoryError> {
        let (app, table) = (app.to_string(), table.to_string());
        self.with_client(move |c| Ok(scaffoldry_data::records::id_before_table(c, &app, &table)?))
    }

    /// Empties the pending list of the GIN index on `search`: its entries go into the index itself, and no write waits for it again until
    /// the list has grown once more.
    pub fn clean_search_list(&self) -> Result<(), RepositoryError> {
        self.with_client(|c| {
            c.query_one("SELECT gin_clean_pending_list('idx_dataset_records_search'::regclass)", &[])?;
            Ok(())
        })
    }
}
