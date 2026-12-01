//! Reads and writes of `dataset_records`.

use postgres::GenericClient;
use serde_json::Value;
use std::collections::HashMap;

/// The next page of a table after a cursor. The row comparison walks the paging index.
pub const PAGE_SQL: &str = "SELECT id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_at::text AS created_at_text, created_by, version \
     FROM dataset_records \
     WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL AND (created_at, id) > ($3::text::timestamptz, $4::text) \
     ORDER BY created_at, id LIMIT $5";

/// The first page of a table.
pub const FIRST_PAGE_SQL: &str = "SELECT id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_at::text AS created_at_text, created_by, version \
     FROM dataset_records \
     WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL \
     ORDER BY created_at, id LIMIT $3";

/// A record to store. `table_id` is the table the data names.
pub struct NewRecord<'a> {
    pub id: &'a str,
    pub app_slug: &'a str,
    pub data: &'a Value,
    pub ceds_mapping: &'a Value,
    pub is_ferpa_sensitive: bool,
    pub created_by: Option<&'a str>,
    pub table_id: &'a str,
}

/// A record soft-deleted by `soft_delete`, as it was.
pub struct Deleted {
    pub data: Value,
    pub version: i32,
    pub table_id: String,
}

/// Replaces a record's JSON without raising its version.
pub fn set_data<C: GenericClient>(tx: &mut C, app_slug: &str, id: &str, data: &Value) -> Result<(), postgres::Error> {
    tx.execute("UPDATE dataset_records SET data = $3 WHERE app_slug = $1 AND id = $2", &[&app_slug, &id, data])?;
    Ok(())
}

/// Inserts a new record at version 1.
pub fn insert<C: GenericClient>(tx: &mut C, r: &NewRecord<'_>) -> Result<(), postgres::Error> {
    tx.execute(
        "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_by, table_id) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
        &[&r.id, &r.app_slug, &r.data, &r.ceds_mapping, &r.is_ferpa_sensitive, &r.created_by, &r.table_id],
    )?;
    Ok(())
}

/// Reads a live record's JSON before an upsert, locking the row. The id alone names it.
pub fn data_for_update<C: GenericClient>(tx: &mut C, id: &str) -> Result<Option<Value>, postgres::Error> {
    Ok(tx.query_opt("SELECT data FROM dataset_records WHERE id = $1 FOR UPDATE", &[&id])?.map(|r| r.get(0)))
}

/// Inserts a record, or replaces the one with its id and raises its version. Returns the version.
pub fn upsert<C: GenericClient>(tx: &mut C, r: &NewRecord<'_>) -> Result<i32, postgres::Error> {
    Ok(tx
        .query_one(
            "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_by, table_id) \
             VALUES ($1, $2, $3, $4, $5, $6, $7) \
             ON CONFLICT (id) DO UPDATE SET \
                data = EXCLUDED.data, \
                ceds_mapping = EXCLUDED.ceds_mapping, \
                is_ferpa_sensitive = EXCLUDED.is_ferpa_sensitive, \
                table_id = EXCLUDED.table_id, \
                version = dataset_records.version + 1 \
             RETURNING version",
            &[&r.id, &r.app_slug, &r.data, &r.ceds_mapping, &r.is_ferpa_sensitive, &r.created_by, &r.table_id],
        )?
        .get(0))
}

/// A live record's JSON and version, locked for update.
pub fn live_for_update<C: GenericClient>(tx: &mut C, app_slug: &str, id: &str) -> Result<Option<(Value, i32)>, postgres::Error> {
    Ok(tx
        .query_opt(
            "SELECT data, version FROM dataset_records WHERE app_slug = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE",
            &[&app_slug, &id],
        )?
        .map(|r| (r.get(0), r.get(1))))
}

/// Saves new JSON and the table it names, and raises the version. Returns the new version.
pub fn save_data<C: GenericClient>(tx: &mut C, app_slug: &str, id: &str, data: &Value, table_id: &str) -> Result<i32, postgres::Error> {
    Ok(tx
        .query_one(
            "UPDATE dataset_records SET data = $1, table_id = $2, version = version + 1 \
             WHERE app_slug = $3 AND id = $4 RETURNING version",
            &[&data, &table_id, &app_slug, &id],
        )?
        .get(0))
}

/// The version of a live record.
pub fn live_version<C: GenericClient>(tx: &mut C, app_slug: &str, id: &str) -> Result<Option<i32>, postgres::Error> {
    Ok(tx
        .query_opt("SELECT version FROM dataset_records WHERE app_slug = $1 AND id = $2 AND deleted_at IS NULL", &[&app_slug, &id])?
        .map(|r| r.get(0)))
}

/// Moves a live record to trash. With `expected_version`, a record at another version is left alone.
/// `None` when nothing moved.
pub fn soft_delete<C: GenericClient>(
    tx: &mut C,
    app_slug: &str,
    id: &str,
    expected_version: Option<i32>,
    actor: &str,
    batch: Option<uuid::Uuid>,
) -> Result<Option<Deleted>, postgres::Error> {
    let row = match expected_version {
        Some(expected) => tx.query_opt(
            "UPDATE dataset_records SET deleted_at = NOW(), deleted_by = $4, delete_batch = $5 \
             WHERE app_slug = $1 AND id = $2 AND version = $3 AND deleted_at IS NULL RETURNING data, version, table_id",
            &[&app_slug, &id, &expected, &actor, &batch],
        )?,
        None => tx.query_opt(
            "UPDATE dataset_records SET deleted_at = NOW(), deleted_by = $3, delete_batch = $4 \
             WHERE app_slug = $1 AND id = $2 AND deleted_at IS NULL RETURNING data, version, table_id",
            &[&app_slug, &id, &actor, &batch],
        )?,
    };
    Ok(row.map(|r| Deleted { data: r.get(0), version: r.get(1), table_id: r.get(2) }))
}

/// Brings a record out of trash. `None` when it was not in trash.
pub fn restore<C: GenericClient>(tx: &mut C, app_slug: &str, id: &str) -> Result<Option<Deleted>, postgres::Error> {
    let row = tx.query_opt(
        "UPDATE dataset_records SET deleted_at = NULL, deleted_by = NULL, delete_batch = NULL \
         WHERE app_slug = $1 AND id = $2 AND deleted_at IS NOT NULL RETURNING data, version, table_id",
        &[&app_slug, &id],
    )?;
    Ok(row.map(|r| Deleted { data: r.get(0), version: r.get(1), table_id: r.get(2) }))
}

/// Flags a record as sensitive, for the flag Cedar reads. It only raises: a flagged record stays flagged.
pub fn raise_flag<C: GenericClient>(c: &mut C, id: &str) -> Result<(), postgres::Error> {
    c.execute("UPDATE dataset_records SET is_ferpa_sensitive = true WHERE id = $1 AND NOT is_ferpa_sensitive", &[&id])?;
    Ok(())
}

/// One live row as a reader of whole tables sees it: its id, its JSON, and its creation time as text (half of the paging cursor).
pub struct PagedRow {
    pub id: String,
    pub data: Value,
    pub created_at: String,
}

/// The next rows of a table after a cursor `(created_at, id)`, in the order the paging index holds them. `None` starts at the top.
pub fn page_after<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str, after: Option<(&str, &str)>, limit: i64) -> Result<Vec<PagedRow>, postgres::Error> {
    let (from_at, from_id) = (after.map(|a| a.0), after.map(|a| a.1));
    let rows = c.query(
        "SELECT id, data, created_at::text FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL \
         AND ($3::text IS NULL OR (created_at, id) > ($3::text::timestamptz, $4::text)) ORDER BY created_at, id LIMIT $5",
        &[&app_slug, &table_id, &from_at, &from_id, &limit],
    )?;
    Ok(rows.iter().map(|r| PagedRow { id: r.get(0), data: r.get(1), created_at: r.get(2) }).collect())
}

/// The JSON of the live rows of a table that carry these ids. An id that names no live row of the table is left out.
pub fn data_of_ids<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str, ids: &[String]) -> Result<Vec<(String, Value)>, postgres::Error> {
    let rows = c.query("SELECT id, data FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL AND id = ANY($3)", &[&app_slug, &table_id, &ids])?;
    Ok(rows.iter().map(|r| (r.get(0), r.get(1))).collect())
}

// ---------------------------------------------------------------------------------------------------------------------
// Bulk writes phase 2: a batch of rows in a few statements
// ---------------------------------------------------------------------------------------------------------------------

/// One row to save: what the caller read (`old` at `version`, under a lock) and the JSON to write over it.
pub struct Edit<'a> {
    pub id: &'a str,
    pub version: i32,
    pub old: &'a Value,
    pub new: &'a Value,
}

/// The index rows a batch changes: the `(record, field)` pairs to clear, and the rows to write in their place. The server decides
/// which fields changed and what their rows hold. A pair that is not named keeps its rows.
#[derive(Default)]
pub struct IndexEdit {
    pub clear: Vec<(String, String)>,
    pub rows: Vec<(String, crate::index::IndexRow)>,
}

/// A batch of edits of one table.
pub struct Batch<'a> {
    pub app_slug: &'a str,
    pub table_id: &'a str,
    pub edits: &'a [Edit<'a>],
    pub index: &'a IndexEdit,
    /// True raises each version by one. False replaces the JSON and leaves the version, as a recalculation does.
    pub bump_version: bool,
    /// True keeps the key, the unit column and the audience rows of each row that changed them current.
    pub specs: bool,
}

/// What a batch wrote.
#[derive(Debug, PartialEq, Eq)]
pub struct Saved {
    /// The rows written, in the order of the edits, with the version each now holds.
    pub versions: Vec<(String, i32)>,
    /// The rows not written: the version moved since the caller read it, or the row is gone or in trash.
    pub stale: Vec<String>,
}

/// Writes a batch of rows: one `UPDATE ... FROM unnest` for the data and the versions, one statement for the index rows named in
/// the batch, and one each for the keys, units and audience rows of the rows that changed them. A row whose version is not the
/// one read is left as it is and reported in `stale`, and none of its other rows are written. The caller has read the rows
/// under a lock and has decided what may be written. This only stores.
pub fn save_batch<C: GenericClient>(tx: &mut C, b: &Batch<'_>) -> Result<Saved, postgres::Error> {
    if b.edits.is_empty() {
        return Ok(Saved { versions: Vec::new(), stale: Vec::new() });
    }
    let ids: Vec<&str> = b.edits.iter().map(|e| e.id).collect();
    let datas: Vec<&Value> = b.edits.iter().map(|e| e.new).collect();
    let versions: Vec<i32> = b.edits.iter().map(|e| e.version).collect();
    let step: i32 = i32::from(b.bump_version);
    let rows = tx.query(
        "UPDATE dataset_records r SET data = u.d, table_id = $2, version = r.version + $3 \
         FROM unnest($4::text[], $5::jsonb[], $6::int[]) AS u(id, d, v) \
         WHERE r.app_slug = $1 AND r.id = u.id AND r.version = u.v AND r.deleted_at IS NULL \
         RETURNING r.id, r.version",
        &[&b.app_slug, &b.table_id, &step, &ids, &datas, &versions],
    )?;
    let written: HashMap<String, i32> = rows.iter().map(|r| (r.get(0), r.get(1))).collect();
    let saved = Saved {
        versions: b.edits.iter().filter_map(|e| written.get(e.id).map(|v| (e.id.to_string(), *v))).collect(),
        stale: b.edits.iter().filter(|e| !written.contains_key(e.id)).map(|e| e.id.to_string()).collect(),
    };
    let clear: Vec<(String, String)> = b.index.clear.iter().filter(|(r, _)| written.contains_key(r)).cloned().collect();
    let rows: Vec<(String, crate::index::IndexRow)> = b
        .index
        .rows
        .iter()
        .filter(|(r, _)| written.contains_key(r))
        .map(|(r, row)| (r.clone(), crate::index::IndexRow { field: row.field.clone(), ord: row.ord, num: row.num, txt: row.txt.clone(), ts: row.ts.clone() }))
        .collect();
    crate::index::replace_fields(tx, b.app_slug, b.table_id, &clear, &rows)?;
    if b.specs {
        let changed: Vec<(&str, Option<&Value>, &Value)> = b.edits.iter().filter(|e| written.contains_key(e.id)).map(|e| (e.id, Some(e.old), e.new)).collect();
        crate::specs::write_batch(tx, b.app_slug, b.table_id, &changed)?;
    }
    Ok(saved)
}

/// Inserts new records at version 1 in one statement, with the index rows the caller names, and (with `specs`) their keys, unit
/// columns and audience rows. A key another row holds raises the unique violation `keys::is_taken` names, for the whole batch.
pub fn insert_batch<C: GenericClient>(
    tx: &mut C,
    app_slug: &str,
    table_id: &str,
    rows: &[NewRecord<'_>],
    index: &[(String, crate::index::IndexRow)],
    specs: bool,
) -> Result<(), postgres::Error> {
    if rows.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = rows.iter().map(|r| r.id).collect();
    let datas: Vec<&Value> = rows.iter().map(|r| r.data).collect();
    let cedss: Vec<&Value> = rows.iter().map(|r| r.ceds_mapping).collect();
    let flags: Vec<bool> = rows.iter().map(|r| r.is_ferpa_sensitive).collect();
    let by: Vec<Option<&str>> = rows.iter().map(|r| r.created_by).collect();
    let tables: Vec<&str> = rows.iter().map(|r| r.table_id).collect();
    tx.execute(
        "INSERT INTO dataset_records (id, app_slug, data, ceds_mapping, is_ferpa_sensitive, created_by, table_id) \
         SELECT u.id, $1, u.d, u.c, u.f, u.b, u.t FROM unnest($2::text[], $3::jsonb[], $4::jsonb[], $5::bool[], $6::text[], $7::text[]) AS u(id, d, c, f, b, t)",
        &[&app_slug, &ids, &datas, &cedss, &flags, &by, &tables],
    )?;
    crate::index::insert_rows(tx, app_slug, table_id, index)?;
    if specs {
        let all: Vec<(&str, Option<&Value>, &Value)> = rows.iter().map(|r| (r.id, None, r.data)).collect();
        crate::specs::write_batch(tx, app_slug, table_id, &all)?;
    }
    Ok(())
}
