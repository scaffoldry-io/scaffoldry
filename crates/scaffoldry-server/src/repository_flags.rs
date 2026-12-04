//! Bulk writes phase 3: the stored sensitivity flag after a label changes.
//!
//! A label change used to set again the flag of every row of its table inside the request: one transaction, one lock on each row,
//! 145 s at a million rows. It now does two small things in its own transaction. It raises `flag_status.wanted` for the table, and it
//! queues one `recompute_flags` job. The job works through the table a page at a time and then sets `done`.
//!
//! Until `done` has caught up with `wanted`, the table is stale, and every reader of the stored flag treats every row of it as
//! protected (`flags_pending`). The table's own state says so, and not the job's: a job that fails, is cancelled or is waiting
//! leaves the table closed.

use crate::repository::{PostgresRepository, RepositoryError};
use serde_json::json;

/// The job that sets the flags of one table.
pub const KIND: &str = "recompute_flags";

/// Who the job is queued by. It is the system's follow-up to a change, and the change's own ledger entry names the person. Queued in
/// the person's name, it would count against the jobs they may have waiting, and five label changes would stop them starting an export.
const ACTOR: &str = "flags@scaffoldry.internal";

/// A label change touched this table. Raises the number of changes asked for, and queues the job that catches up, unless one is
/// already queued. A job that is running does not count: it may have read the labels before this change, so the change needs a job
/// of its own that starts afterwards. Call it in the transaction of the change, so either both are kept or neither is.
pub(crate) fn mark_stale(tx: &mut postgres::Transaction<'_>, app_slug: &str, table_id: &str) -> Result<(), RepositoryError> {
    tx.execute(
        "INSERT INTO flag_status (app_slug, table_id, wanted) VALUES ($1, $2, 1) \
         ON CONFLICT (app_slug, table_id) DO UPDATE SET wanted = flag_status.wanted + 1, updated_at = NOW()",
        &[&app_slug, &table_id],
    )?;
    crate::jobs::enqueue_once_in_tx(tx, KIND, &json!({ "app_slug": app_slug, "table_id": table_id }), ACTOR)?;
    Ok(())
}

impl PostgresRepository {
    /// True while the stored flags of a table are not caught up with its labels. A read that cannot be answered counts as pending, so
    /// the table is treated as protected. A table that has never had a change has no row, and is not pending.
    pub fn flags_pending(&self, app_slug: &str, table_id: &str) -> bool {
        let (slug, table) = (scaffoldry_engine::stored_slug(app_slug).to_string(), table_id.to_string());
        self.with_client(move |c| {
            Ok(c.query_opt("SELECT wanted > done FROM flag_status WHERE app_slug = $1 AND table_id = $2", &[&slug, &table])?
                .is_some_and(|r| r.get::<_, bool>(0)))
        })
        .unwrap_or(true)
    }

    /// `(wanted, done)` of a table.
    pub fn flag_counts(&self, app_slug: &str, table_id: &str) -> Result<(i64, i64), RepositoryError> {
        let (slug, table) = (app_slug.to_string(), table_id.to_string());
        self.with_client(move |c| Ok(c.query_opt("SELECT wanted, done FROM flag_status WHERE app_slug = $1 AND table_id = $2", &[&slug, &table])?.map_or((0, 0), |r| (r.get(0), r.get(1)))))
    }

    /// A pass that started when `wanted` was `seen` has set every row. Records it, and returns the counts as they are now. A change
    /// that came in during the pass shows as `wanted` above `done`, and the job goes round again.
    pub fn flags_settled(&self, app_slug: &str, table_id: &str, seen: i64) -> Result<(i64, i64), RepositoryError> {
        let (slug, table) = (app_slug.to_string(), table_id.to_string());
        self.with_client(move |c| {
            let r = c.query_one(
                "UPDATE flag_status SET done = GREATEST(done, $3), updated_at = NOW() WHERE app_slug = $1 AND table_id = $2 RETURNING wanted, done",
                &[&slug, &table, &seen],
            )?;
            Ok((r.get(0), r.get(1)))
        })
    }
}
