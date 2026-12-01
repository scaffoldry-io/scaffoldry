//! Bulk writes phase 2: a batch of records written in a few statements.
//!
//! A job that changes many rows reads a page of them under a lock, decides what each becomes, and hands the page here. The rules are
//! those of `update_record_in_tx` and `insert_record_in_tx`, and nothing is relaxed:
//!
//! - a row whose version is not the one asked for is left alone and reported as a conflict, and a row that is gone is reported missing
//! - a write that changes nothing is skipped: no new version, no history
//! - the stored formulas run on the new data first
//! - every written row gets a history entry in the job's batch, the new version, the notice the streams hear and the webhooks it matches
//! - the key, the unit column and the audience rows are written, and refuse what a single write refuses
//! - the index rows are written for the indexed fields whose values changed, and for no others
//!
//! What cannot be done for a whole page is done for the row alone, in the same transaction, by the single-row function: a row that
//! changes a link field (the mirror side and the rollups follow), a row of a table whose rollups other tables read, and a row that moves
//! to another table. Their number is small, or the page is no faster than it was.
//!
//! The SQL on the row tables is in `scaffoldry_data::records::save_batch`. The history, the notices and the webhooks stay here.

use crate::repository::{
    apply_formulas, diff_fields, table_id_of, update_record_in_tx, insert_record_in_tx, RecordWrite, WriteCtx,
};
use crate::repository_links::linked_ids;
use crate::state::DatasetRecord;
use serde_json::{Map, Value};

/// One row of a page: what the job read under its lock, and what it wants the row to become.
pub struct RowEdit {
    pub id: String,
    /// The version the job read.
    pub version: i32,
    pub old: Value,
    pub new: Value,
    /// The version the caller expects, when it asked for a check.
    pub expected_version: Option<i32>,
}

/// What kind of write a page is.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// A write of the record: a new version, a history entry, the key, the unit and the audience.
    Record,
    /// A stored value written again, such as a formula after its definition changed: the data and the index rows, with no new version.
    Stored,
}

/// The index edit for the fields of `ctx.index_fields` whose value differs between `old` and `new`.
fn index_edit(into: &mut scaffoldry_data::records::IndexEdit, id: &str, old: Option<&Value>, new: &Value, ctx: &WriteCtx) {
    for field in &ctx.index_fields {
        let before = old.and_then(|o| o.get(&field.name));
        if old.is_some() && before == new.get(&field.name) {
            continue;
        }
        if old.is_some() {
            into.clear.push((id.to_string(), field.name.clone()));
        }
        into.rows.extend(crate::repository_index::rows_for_field(id, new, field));
    }
}

/// True when a row has to be written alone: it changes a link, its table has rollups, or it moves to another table.
fn needs_the_single_write(e: &RowEdit, table: &str, ctx: &WriteCtx) -> bool {
    !ctx.computed.is_empty()
        || table_id_of(&e.new) != table
        || ctx.links.iter().any(|l| linked_ids(e.old.get(&l.field)) != linked_ids(e.new.get(&l.field)))
}

/// Writes a page of updates to the records of one table, in the caller's transaction. Returns what each row came to, by id, in no
/// set order. The rows must have been read under a lock, so the only version that can move under the batch is a row the caller
/// did not lock.
pub fn update_records_in_tx(
    tx: &mut postgres::Transaction<'_>,
    slug: &str,
    table: &str,
    edits: Vec<RowEdit>,
    mode: Mode,
    ctx: &WriteCtx,
) -> Result<Vec<(String, RecordWrite)>, postgres::Error> {
    let mut out: Vec<(String, RecordWrite)> = Vec::with_capacity(edits.len());
    // (edit, new data after formulas, the history changes)
    let mut batch: Vec<(RowEdit, Map<String, Value>)> = Vec::new();
    let mut alone: Vec<RowEdit> = Vec::new();
    for mut e in edits {
        match mode {
            Mode::Stored => {
                if e.new == e.old {
                    out.push((e.id.clone(), RecordWrite::Saved(e.version)));
                } else {
                    batch.push((e, Map::new()));
                }
            }
            Mode::Record => {
                if e.expected_version.is_some_and(|expected| expected != e.version) {
                    out.push((e.id.clone(), RecordWrite::Conflict(e.version)));
                    continue;
                }
                if needs_the_single_write(&e, table, ctx) {
                    alone.push(e);
                    continue;
                }
                apply_formulas(&mut e.new, ctx);
                let changes = diff_fields(Some(&e.old), Some(&e.new), &ctx.computed_fields);
                if changes.is_empty() {
                    out.push((e.id.clone(), RecordWrite::Saved(e.version)));
                } else {
                    batch.push((e, changes));
                }
            }
        }
    }
    for e in alone {
        let result = update_record_in_tx(tx, slug, &e.id, &e.new, e.expected_version, ctx)?;
        out.push((e.id, result));
    }
    if batch.is_empty() {
        return Ok(out);
    }

    let mut index = scaffoldry_data::records::IndexEdit::default();
    for (e, _) in &batch {
        index_edit(&mut index, &e.id, Some(&e.old), &e.new, ctx);
    }
    let edits: Vec<scaffoldry_data::records::Edit<'_>> =
        batch.iter().map(|(e, _)| scaffoldry_data::records::Edit { id: &e.id, version: e.version, old: &e.old, new: &e.new }).collect();
    let saved = scaffoldry_data::records::save_batch(
        tx,
        &scaffoldry_data::records::Batch { app_slug: slug, table_id: table, edits: &edits, index: &index, bump_version: mode == Mode::Record, specs: mode == Mode::Record },
    )?;
    for id in &saved.stale {
        // The version moved, or the row is gone or in trash: the answer a single write gives.
        out.push((
            id.clone(),
            match scaffoldry_data::records::live_version(tx, slug, id)? {
                Some(v) => RecordWrite::Conflict(v),
                None => RecordWrite::Missing,
            },
        ));
    }
    if mode == Mode::Record {
        let history: Vec<(&str, i32, &Map<String, Value>)> = saved
            .versions
            .iter()
            .filter_map(|(id, v)| batch.iter().find(|(e, _)| &e.id == id).map(|(e, c)| (e.id.as_str(), *v, c)))
            .collect();
        write_history_batch(tx, slug, table, &history, ctx.action.unwrap_or("update"), ctx)?;
    }
    for (id, v) in saved.versions {
        out.push((id, RecordWrite::Saved(v)));
    }
    Ok(out)
}

/// Writes a page of new records of one table, in the caller's transaction. A record that holds a link goes in alone.
/// A key another record holds raises the unique violation `keys::is_taken` names, and nothing of the page is written, so the caller
/// may write the page again, one record at a time.
pub fn insert_records_in_tx(tx: &mut postgres::Transaction<'_>, table: &str, recs: &[DatasetRecord], ctx: &WriteCtx) -> Result<(), postgres::Error> {
    let mut rows: Vec<DatasetRecord> = Vec::with_capacity(recs.len());
    for rec in recs {
        if !ctx.computed.is_empty() || table_id_of(&rec.data) != table || ctx.links.iter().any(|l| !linked_ids(rec.data.get(&l.field)).is_empty()) {
            insert_record_in_tx(tx, rec, ctx)?;
            continue;
        }
        let mut rec = rec.clone();
        apply_formulas(&mut rec.data, ctx);
        rows.push(rec);
    }
    if rows.is_empty() {
        return Ok(());
    }
    let mut index = scaffoldry_data::records::IndexEdit::default();
    for rec in &rows {
        index_edit(&mut index, &rec.id, None, &rec.data, ctx);
    }
    let new: Vec<scaffoldry_data::records::NewRecord<'_>> = rows
        .iter()
        .map(|r| scaffoldry_data::records::NewRecord {
            id: &r.id,
            app_slug: &r.app_slug,
            data: &r.data,
            ceds_mapping: &r.ceds_mapping,
            is_ferpa_sensitive: r.is_ferpa_sensitive,
            created_by: r.created_by.as_deref(),
            table_id: table,
        })
        .collect();
    let slug = rows[0].app_slug.clone();
    scaffoldry_data::records::insert_batch(tx, &slug, table, &new, &index.rows, true)?;
    let changes: Vec<Map<String, Value>> = rows.iter().map(|r| diff_fields(None, Some(&r.data), &ctx.computed_fields)).collect();
    let history: Vec<(&str, i32, &Map<String, Value>)> = rows.iter().zip(&changes).map(|(r, c)| (r.id.as_str(), 1, c)).collect();
    write_history_batch(tx, &slug, table, &history, ctx.action.unwrap_or("create"), ctx)
}

/// The history rows of a page in one statement, then what `write_history` does for each: the notice the streams hear, and the
/// webhooks the write matches. A comment is not a change to a record, so it makes neither.
fn write_history_batch(
    tx: &mut postgres::Transaction<'_>,
    slug: &str,
    table: &str,
    rows: &[(&str, i32, &Map<String, Value>)],
    action: &str,
    ctx: &WriteCtx,
) -> Result<(), postgres::Error> {
    if rows.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = rows.iter().map(|(id, _, _)| *id).collect();
    let versions: Vec<i32> = rows.iter().map(|(_, v, _)| *v).collect();
    let changes: Vec<Value> = rows.iter().map(|(_, _, c)| Value::Object((*c).clone())).collect();
    tx.execute(
        "INSERT INTO record_history (app_slug, table_id, record_id, version, action, changes, actor, actor_kind, token_label, batch_id, reverts_batch, acted_by, on_behalf_of) \
         SELECT $1, $2, u.r, u.v, $3, u.c, $4, $5, $6, $7, $8, $9, $10 FROM unnest($11::text[], $12::int[], $13::jsonb[]) AS u(r, v, c)",
        &[&slug, &table, &action, &ctx.actor, &ctx.kind.as_str(), &ctx.token_label, &ctx.batch_id, &ctx.reverts_batch, &ctx.acted_by, &ctx.on_behalf_of, &ids, &versions, &changes],
    )?;
    let kind = match action {
        "comment" => return Ok(()),
        "create" | "delete" | "restore" => action,
        _ => "update",
    };
    for (id, version, c) in rows {
        crate::webhooks::enqueue_in_tx(tx, &ctx.webhooks, slug, table, id, *version, action, c)?;
    }
    let notices: Vec<String> = rows
        .iter()
        .map(|(id, version, _)| serde_json::json!({ "app": slug, "table": table, "record": id, "version": version, "kind": kind }).to_string())
        .collect();
    tx.execute("SELECT pg_notify('scaffoldry_changes', n) FROM unnest($1::text[]) AS n", &[&notices])?;
    Ok(())
}
