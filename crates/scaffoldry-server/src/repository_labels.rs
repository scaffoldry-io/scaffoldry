//! Admin console phase 4: the label table and the classification of published datasets.
//!
//! A label change, the flags it moves on records, the cache counter and the ledger entry commit together, so a server that reads
//! the counter after the commit sees all of it, and a failed write leaves none of it.

use crate::repository::{append_ledger_in_tx, AppendDecisionParams, PostgresRepository, RepositoryError};
use scaffoldry_core::{LedgerEntry, PublishedDataset};
use scaffoldry_engine::{DataLabel, LabelSet};

/// One change to one field's label. `None` removes the label.
#[derive(Debug, Clone)]
pub struct LabelChange {
    pub app_slug: String,
    pub table_id: String,
    pub field: String,
    pub sensitive: Option<bool>,
}

/// A table whose records' stored flags a change makes stale. The change marks it, and the job `recompute_flags` sets the flags again.
#[derive(Debug, Clone)]
pub struct FlagTable {
    pub app_slug: String,
    pub table_id: String,
}

impl PostgresRepository {
    /// Every label. The set holds exceptions only.
    pub fn list_labels(&self) -> Result<LabelSet, RepositoryError> {
        self.with_client(|c| {
            Ok(scaffoldry_data::labels::list(c)?
                .into_iter()
                // Destructured, so the flag is moved into the label and never read here (effective_sensitivity_test).
                .map(|scaffoldry_data::labels::LabelRow { app_slug, table_id, field, ferpa_sensitive, note, set_by, categories }| {
                    ((app_slug, table_id, field), DataLabel { ferpa_sensitive, note, set_by, categories })
                })
                .collect())
        })
    }

    /// Writes the label changes, marks the tables they touch as needing their stored flags set again (the job `recompute_flags` does
    /// it, a page at a time), raises the `labels` counter and appends the ledger entry, in one transaction. No row is written here.
    pub fn apply_labels(&self, changes: Vec<LabelChange>, note: &str, by: &str, flags: Vec<FlagTable>, ledger: AppendDecisionParams) -> Result<LedgerEntry, RepositoryError> {
        let (note, by) = (note.to_string(), by.to_string());
        self.with_client(move |c| {
            let mut tx = c.transaction()?;
            let by = by.as_str();
            for ch in &changes {
                match ch.sensitive {
                    Some(v) => scaffoldry_data::labels::set_sensitive(&mut tx, &ch.app_slug, &ch.table_id, &ch.field, v, &note, by)?,
                    None => scaffoldry_data::labels::remove(&mut tx, &ch.app_slug, &ch.table_id, &ch.field)?,
                };
            }
            for t in &flags {
                crate::repository_flags::mark_stale(&mut tx, &t.app_slug, &t.table_id, by)?;
            }
            crate::cache::bump(&mut tx, "labels")?;
            let entry = append_ledger_in_tx(&mut tx, ledger)?;
            tx.commit()?;
            Ok(entry)
        })
    }

    /// Sets a published dataset's sensitivity level, in the column and in the stored payload together, and appends the ledger
    /// entry. `None` when there is no such dataset. Returns the level it had.
    pub fn classify_dataset(&self, id: &str, level: &str, ledger: impl FnOnce(&str) -> AppendDecisionParams + Send + 'static) -> Result<Option<String>, RepositoryError> {
        let (id, level) = (id.to_string(), level.to_string());
        self.with_client(move |c| {
            let mut tx = c.transaction()?;
            let Some(was) = tx.query_opt("SELECT sensitivity_level FROM published_datasets WHERE id = $1 FOR UPDATE", &[&id])?.map(|r| r.get::<_, String>(0)) else { return Ok(None) };
            tx.execute(
                "UPDATE published_datasets SET sensitivity_level = $2, payload = jsonb_set(payload, '{sensitivity_level}', to_jsonb($3::text)), updated_at = NOW() WHERE id = $1",
                &[&id, &level, &level],
            )?;
            crate::cache::bump(&mut tx, "datasets")?;
            append_ledger_in_tx(&mut tx, ledger(&was))?;
            tx.commit()?;
            Ok(Some(was))
        })
    }

    /// The published datasets, oldest first.
    pub fn published_datasets(&self) -> Result<Vec<PublishedDataset>, RepositoryError> {
        self.list_published_datasets()
    }
}
