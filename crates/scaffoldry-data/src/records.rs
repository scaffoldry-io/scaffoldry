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

/// The id of a record that a bulk job makes: `rec_`, the time in milliseconds as 12 hexadecimal digits, then 80 random bits as 20.
///
/// Ids made one after another sort one after another. A random id puts each insert on a random page of the primary key and of every
/// index and table that starts with the record id, and a job that walks a table by id then reads its heap at random. At a million
/// rows, the same conversion of imported rows ran at 3,175 rows a second with random ids and 4,376 with these, and wrote 24,244 bytes
/// of log a row instead of 9,961, because each page touched after a checkpoint is written whole. Loading a million rows took 567 to
/// 630 s with a file of 100,000 rows taking 34 s at first and 82 s at the end, and now 396 s with every file taking 34 to 41 s.
/// The 80 random bits are what keeps the id unguessable: the time is not a secret. The record carries it already, as `created_at`, and
/// the id is shown to no one who cannot read the record. Two makers meet only when they make an id in the same millisecond with
/// the same 80 bits, and the primary key refuses a repeat.
pub fn new_record_id() -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let random = uuid::Uuid::new_v4();
    let b = random.as_bytes();
    // Bytes 6 and 8 of a version 4 UUID hold its version and variant, so they are not random. The other ten are.
    let mut id = format!("rec_{:012x}", ms & 0xffff_ffff_ffff);
    for byte in b[..6].iter().chain(&b[9..13]) {
        id.push_str(&format!("{byte:02x}"));
    }
    id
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

/// The paging statements. The creation time is returned under the name `created_at_text`, not `created_at`. A statement that
/// orders by `created_at` while it returns `created_at::text` under that same name orders by the text, and the paging index cannot
/// serve a sort of text: the database reads the whole table and sorts it for every page. At a million rows that took 0.9 s a page
/// (bulk writes phase 3). A test reads the plan of each statement.
pub const PAGE_FIRST_SQL: &str = "SELECT id, data, created_at::text AS created_at_text FROM dataset_records \
     WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL ORDER BY created_at, id LIMIT $3";
pub const PAGE_AFTER_SQL: &str = "SELECT id, data, created_at::text AS created_at_text FROM dataset_records \
     WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL AND (created_at, id) > ($3::text::timestamptz, $4::text) \
     ORDER BY created_at, id LIMIT $5";
/// The same two, each row locked `FOR SHARE` until the transaction ends. A job that copies a row's values into another table reads
/// with these, so no write slips between its read and its insert.
pub const LOCKED_FIRST_SQL: &str = "SELECT id, data, created_at::text AS created_at_text FROM dataset_records \
     WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL ORDER BY created_at, id LIMIT $3 FOR SHARE";
pub const LOCKED_AFTER_SQL: &str = "SELECT id, data, created_at::text AS created_at_text FROM dataset_records \
     WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL AND (created_at, id) > ($3::text::timestamptz, $4::text) \
     ORDER BY created_at, id LIMIT $5 FOR SHARE";

fn paged<C: GenericClient>(c: &mut C, first: &str, next: &str, app_slug: &str, table_id: &str, after: Option<(&str, &str)>, limit: i64) -> Result<Vec<PagedRow>, postgres::Error> {
    let rows = match after {
        None => c.query(first, &[&app_slug, &table_id, &limit])?,
        Some((at, id)) => c.query(next, &[&app_slug, &table_id, &at, &id, &limit])?,
    };
    Ok(rows.iter().map(|r| PagedRow { id: r.get(0), data: r.get(1), created_at: r.get(2) }).collect())
}

/// The next rows of a table after a cursor `(created_at, id)`, in the order the paging index holds them. `None` starts at the top.
pub fn page_after<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str, after: Option<(&str, &str)>, limit: i64) -> Result<Vec<PagedRow>, postgres::Error> {
    paged(c, PAGE_FIRST_SQL, PAGE_AFTER_SQL, app_slug, table_id, after, limit)
}

/// `page_after`, with each row locked against writers until the transaction ends.
pub fn page_after_locked<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str, after: Option<(&str, &str)>, limit: i64) -> Result<Vec<PagedRow>, postgres::Error> {
    paged(c, LOCKED_FIRST_SQL, LOCKED_AFTER_SQL, app_slug, table_id, after, limit)
}

/// The largest id before the first live row of a table, of any table, or `None` when nothing comes before it or the table has no row.
/// A walk that reads its pages in the order of the ids starts here, so its first page does not read the rows of the tables before it.
pub fn id_before_table<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str) -> Result<Option<String>, postgres::Error> {
    Ok(c.query_one(
        "SELECT max(id) FROM dataset_records WHERE id < \
         (SELECT min(id) FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL)",
        &[&app_slug, &table_id],
    )?
    .get(0))
}

/// How many live rows a table holds.
pub fn count_live<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str) -> Result<i64, postgres::Error> {
    Ok(c.query_one("SELECT count(*) FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL", &[&app_slug, &table_id])?.get(0))
}

// ---------------------------------------------------------------------------------------------------------------------
// Bulk writes phase 3: the stored flag, set again a page at a time
// ---------------------------------------------------------------------------------------------------------------------

/// What a row's stored flag should be: it holds a value (not `null`, not empty text, not an empty list) in one of the fields in `$3`,
/// or it carries a tag in `$4` (the categories settings mark protected), or the dataset's floor holds one. `a` is the table's alias
/// with its dot, or empty. A flag set from this is the one a label change meant. It may lower a flag as well as raise it.
fn flag_now(a: &str) -> String {
    format!(
        "(EXISTS (SELECT 1 FROM unnest($3::text[]) AS f(name) WHERE {a}data->f.name IS NOT NULL AND {a}data->f.name NOT IN ('null'::jsonb, '\"\"'::jsonb, '[]'::jsonb)) \
         OR {a}tags && $4::text[] \
         OR COALESCE((SELECT d.label_floor && $4::text[] FROM datasets d WHERE d.app_slug = $1 AND d.table_id = $2), false))"
    )
}

/// One page of live rows, read and set in one statement. Parameters: app, table, the fields that are sensitive, the protected
/// categories, the cursor `(created_at, id)` when there is one, and the page size. It returns how many rows the page read, how
/// many flags it changed, and the last row's `(created_at, id)`.
fn reflag_page_sql(after: bool) -> String {
    let (cursor, limit) = if after { ("AND (created_at, id) > ($5::text::timestamptz, $6::text)", "$7") } else { ("", "$5") };
    format!(
        "WITH page AS (SELECT id, created_at FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NULL {cursor} \
                       ORDER BY created_at, id LIMIT {limit}), \
              changed AS (UPDATE dataset_records r SET is_ferpa_sensitive = {now} FROM page \
                          WHERE r.id = page.id AND r.is_ferpa_sensitive IS DISTINCT FROM {now} RETURNING 1) \
         SELECT (SELECT count(*) FROM page), (SELECT count(*) FROM changed), \
                (SELECT created_at::text AS at FROM page ORDER BY created_at DESC, id DESC LIMIT 1), (SELECT id FROM page ORDER BY created_at DESC, id DESC LIMIT 1)",
        now = flag_now("r."),
    )
}

/// The text of the flag page statement, so a test can ask the database how it is run.
pub fn reflag_page_statement(after: bool) -> String {
    reflag_page_sql(after)
}

/// The result of one page: rows read, flags changed, and where the page ended.
pub struct Reflagged {
    pub read: i64,
    pub changed: i64,
    pub last: Option<(String, String)>,
}

/// Sets the stored flag of the next live rows of a table after a cursor, from what the rows hold now: the values in `names`, the tags in
/// `keep`, and the dataset's floor. The page is one statement. It changes no data and no version, so it writes no history.
pub fn reflag_page<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str, names: &[String], keep: &[String], after: Option<(&str, &str)>, limit: i64) -> Result<Reflagged, postgres::Error> {
    let row = match after {
        None => c.query_one(&reflag_page_sql(false), &[&app_slug, &table_id, &names, &keep, &limit])?,
        Some((at, id)) => c.query_one(&reflag_page_sql(true), &[&app_slug, &table_id, &names, &keep, &at, &id, &limit])?,
    };
    Ok(Reflagged { read: row.get(0), changed: row.get(1), last: row.get::<_, Option<String>>(2).zip(row.get::<_, Option<String>>(3)) })
}

/// Sets the stored flag of up to `limit` rows in trash that do not hold the right one. A row that is set no longer matches, so
/// calling this until it returns 0 visits each row once. Trash has no paging index, and this needs none.
pub fn reflag_trashed<C: GenericClient>(c: &mut C, app_slug: &str, table_id: &str, names: &[String], keep: &[String], limit: i64) -> Result<i64, postgres::Error> {
    let sql = format!(
        "WITH todo AS (SELECT id FROM dataset_records WHERE app_slug = $1 AND table_id = $2 AND deleted_at IS NOT NULL AND is_ferpa_sensitive IS DISTINCT FROM {plain} \
                       LIMIT $5 FOR UPDATE SKIP LOCKED) \
         UPDATE dataset_records r SET is_ferpa_sensitive = {now} FROM todo WHERE r.id = todo.id",
        plain = flag_now(""),
        now = flag_now("r."),
    );
    Ok(c.execute(&sql, &[&app_slug, &table_id, &names, &keep, &limit])? as i64)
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
