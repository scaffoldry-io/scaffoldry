//! Job handlers that touch many records: building an index, and catching stored flags up with a
//! label. Each commits one batch at a time and saves a checkpoint, so a stopped job resumes.

use crate::jobs::{JobCtx, JobError};
use crate::pace::{Batches, Pace, SearchList, SEARCH_LIST_ROWS};
use crate::repository_index::copy_batch;
use scaffoldry_engine::{AppManifest, FieldSpec};
use serde_json::{json, Value};

/// Records per batch.
const BATCH: i64 = 2_000;

struct Target {
    app_slug: String,
    table_id: String,
    fields: Vec<String>,
    batch: i64,
}

fn target(payload: &Value) -> Result<Target, JobError> {
    let text = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_string).ok_or_else(|| JobError::Permanent(format!("the job has no '{key}'")));
    let fields = payload
        .get("fields")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>())
        .filter(|f| !f.is_empty())
        .ok_or_else(|| JobError::Permanent("the job names no fields".to_string()))?;
    let batch = payload.get("batch_size").and_then(Value::as_i64).filter(|n| *n > 0).unwrap_or(BATCH);
    Ok(Target { app_slug: text("app_slug")?, table_id: text("table_id")?, fields, batch })
}

fn retry(e: impl std::fmt::Display) -> JobError {
    JobError::Retry(e.to_string())
}

fn resume_point(ctx: &JobCtx) -> (Option<(String, String)>, i64) {
    match ctx.load_checkpoint() {
        Some(cp) => {
            let at = cp.get("created_at").and_then(Value::as_str);
            let id = cp.get("id").and_then(Value::as_str);
            let done = cp.get("done").and_then(Value::as_i64).unwrap_or(0);
            (at.zip(id).map(|(a, i)| (a.to_string(), i.to_string())), done)
        }
        None => (None, 0),
    }
}

fn save(ctx: &JobCtx, last: &Option<(String, String)>, done: i64, total: i64) -> Result<(), JobError> {
    if let Some((at, id)) = last {
        ctx.checkpoint(json!({ "created_at": at, "id": id, "done": done }))?;
    }
    ctx.progress(done, total)
}

/// Writes the index rows of the named fields for every record of a table, then marks the fields
/// `ready`.
pub fn build_index(ctx: &JobCtx, payload: Value) -> Result<Value, JobError> {
    let t = target(&payload)?;
    let repo = ctx.repository();
    let (slug, table, names) = (t.app_slug.clone(), t.table_id.clone(), t.fields.clone());
    // The approved manifest says what each field is.
    let specs: Vec<FieldSpec> = repo
        .with_client(move |c| {
            let row = c.query_opt("SELECT manifest FROM app_manifests WHERE slug = $1", &[&slug])?;
            let manifest: Option<AppManifest> = row.and_then(|r| serde_json::from_value(r.get::<_, Value>(0)).ok());
            Ok(manifest
                .and_then(|m| m.tables.into_iter().find(|x| x.id == table))
                .map(|x| x.fields.into_iter().filter(|f| names.contains(&f.name)).collect())
                .unwrap_or_default())
        })
        .map_err(retry)?;
    if specs.is_empty() {
        return ctx.result(json!({ "records": 0, "skipped": "the app, table, or fields are gone" }));
    }

    let (slug, table) = (t.app_slug.clone(), t.table_id.clone());
    let total: i64 = repo.with_client(move |c| Ok(scaffoldry_data::records::count_live(c, &slug, &table)?)).map_err(retry)?;
    let (mut after, mut done) = resume_point(ctx);
    let mut pace = Pace::new(t.batch);
    let mut batches = Batches::default();
    loop {
        if ctx.cancelled()? {
            return Err(JobError::Cancelled);
        }
        let (slug, table, specs, from, size) = (t.app_slug.clone(), t.table_id.clone(), specs.clone(), after.clone(), pace.rows());
        let started = std::time::Instant::now();
        let batch = repo
            .with_client(move |c| {
                let mut tx = c.transaction()?;
                crate::pace::async_commit(&mut tx)?;
                let b = copy_batch(&mut tx, &slug, &table, &specs, from.as_ref(), size)?;
                tx.commit()?;
                Ok(b)
            })
            .map_err(retry)?;
        let took = started.elapsed();
        pace.took(batch.read as i64, took);
        batches.record(took);
        done += batch.read as i64;
        if batch.last.is_some() {
            after = batch.last;
        }
        save(ctx, &after, done, total.max(done))?;
        if (batch.read as i64) < size {
            break;
        }
    }
    let (slug, table, names) = (t.app_slug.clone(), t.table_id.clone(), t.fields.clone());
    repo.with_client(move |c| {
        c.execute(
            "UPDATE index_status SET state = 'ready', updated_at = NOW() WHERE app_slug = $1 AND table_id = $2 AND field = ANY($3)",
            &[&slug, &table, &names],
        )?;
        Ok(())
    })
    .map_err(retry)?;
    let mut result = json!({ "records": done, "fields": t.fields.len() });
    merge(&mut result, batches.report());
    ctx.result(result)
}

/// Rows set in one transaction by the page of trashed rows. A trashed row is rare, and has no paging index, so it is set by the work
/// that is left and not by a cursor.
const TRASH_PAGE: i64 = 1_000;

/// Sets the stored flag of every row of a table again, from what its labels say now. A label change marks the table stale and queues
/// this job. The payload names the app and the table. It does not carry what the labels said: they may have changed since, so the job
/// reads them when it starts.
///
/// A pass reads the number of changes asked for, sets the rows, and records that it caught up to that number. A change that comes in
/// during the pass raises the number again, so the pass is made again, until the table has caught up. Until then every reader treats
/// the table as protected (`flags_pending`). A row is set from its values, its tags and the dataset's floor, so a flag can go down as
/// well as up. A flag that is too high only protects more until the job reaches it.
///
/// A page is one statement (`reflag_page`). The pass sets the rows in trash first, then the live rows, then trash again, so a row that
/// moves between the two while the pass runs is still seen.
pub fn recompute_flags(ctx: &JobCtx, payload: Value) -> Result<Value, JobError> {
    let text = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_string).ok_or_else(|| JobError::Permanent(format!("the job has no '{key}'")));
    let (slug, table) = (text("app_slug")?, text("table_id")?);
    let size = payload.get("batch_size").and_then(Value::as_i64).filter(|n| *n > 0).unwrap_or(BATCH);
    let state = ctx.state().ok_or_else(|| JobError::Retry("the job needs the server's state to read the labels".to_string()))?;
    let repo = ctx.repository();
    let (mut after, mut done) = resume_point(ctx);
    let (mut passes, mut changed_all) = (0i64, 0i64);
    let (mut pace, list, mut batches) = (Pace::new(size), SearchList::new(SEARCH_LIST_ROWS), Batches::default());
    let resumed_at = ctx.load_checkpoint().and_then(|cp| cp.get("wanted").and_then(Value::as_i64));
    loop {
        let (wanted, finished) = repo.flag_counts(&slug, &table).map_err(retry)?;
        if wanted <= finished {
            break;
        }
        // A cursor belongs to the pass it was saved in. A pass for a newer number starts at the top.
        if resumed_at != Some(wanted) {
            (after, done) = (None, 0);
        }
        // The labels as they are now, read after the number above, so a change counted in it is in them.
        state.refresh().map_err(retry)?;
        let manifests = state.engine.read().map_err(|e| JobError::Retry(e.to_string()))?.list_manifests();
        let labels = state.labels.read().map_err(|e| JobError::Retry(e.to_string()))?.clone();
        let Some((names, keep)) = crate::service::data_governance::flag_rule(state, &manifests, &slug, &table, &labels) else {
            // The app or table is gone. Nothing is left to set, and nothing is left to protect.
            repo.flags_settled(&slug, &table, wanted).map_err(retry)?;
            break;
        };
        let total = {
            let (slug, table) = (slug.clone(), table.clone());
            repo.with_client(move |c| Ok(scaffoldry_data::records::count_live(c, &slug, &table)?)).map_err(retry)?
        };
        changed_all += set_trashed(ctx, &slug, &table, &names, &keep, &mut batches)?;
        loop {
            if ctx.cancelled()? {
                return Err(JobError::Cancelled);
            }
            let (s, t, n, k, from, asked) = (slug.clone(), table.clone(), names.clone(), keep.clone(), after.clone(), pace.rows());
            let started = std::time::Instant::now();
            let page = repo
                .with_client(move |c| {
                    let mut tx = c.transaction()?;
                    crate::pace::async_commit(&mut tx)?;
                    let p = scaffoldry_data::records::reflag_page(&mut tx, &s, &t, &n, &k, from.as_ref().map(|(a, i)| (a.as_str(), i.as_str())), asked)?;
                    tx.commit()?;
                    Ok(p)
                })
                .map_err(retry)?;
            let took = started.elapsed();
            pace.took(page.read, took);
            batches.record(took);
            list.settle(repo, page.changed);
            done += page.read;
            changed_all += page.changed;
            if page.last.is_some() {
                after = page.last;
            }
            if let Some((at, id)) = &after {
                ctx.checkpoint(json!({ "created_at": at, "id": id, "done": done, "wanted": wanted }))?;
            }
            ctx.progress(done, total.max(done))?;
            if page.read < asked {
                break;
            }
        }
        changed_all += set_trashed(ctx, &slug, &table, &names, &keep, &mut batches)?;
        passes += 1;
        // Caught up to the number read at the top. A change that came in meanwhile leaves the table stale, and the loop goes round.
        repo.flags_settled(&slug, &table, wanted).map_err(retry)?;
        (after, done) = (None, 0);
    }
    let mut result = json!({ "passes": passes, "records": done, "raised": changed_all });
    merge(&mut result, batches.report());
    ctx.result(result)
}

/// Sets the flag of the rows in trash that do not hold the right one, a page at a time.
fn set_trashed(ctx: &JobCtx, slug: &str, table: &str, names: &[String], keep: &[String], batches: &mut Batches) -> Result<i64, JobError> {
    let mut changed = 0;
    loop {
        if ctx.cancelled()? {
            return Err(JobError::Cancelled);
        }
        let (s, t, n, k) = (slug.to_string(), table.to_string(), names.to_vec(), keep.to_vec());
        let started = std::time::Instant::now();
        let n = ctx
            .repository()
            .with_client(move |c| {
                let mut tx = c.transaction()?;
                crate::pace::async_commit(&mut tx)?;
                let n = scaffoldry_data::records::reflag_trashed(&mut tx, &s, &t, &n, &k, TRASH_PAGE)?;
                tx.commit()?;
                Ok(n)
            })
            .map_err(retry)?;
        batches.record(started.elapsed());
        changed += n;
        if n == 0 {
            return Ok(changed);
        }
    }
}

/// Samples a view's walk so a jump to any row starts at the nearest anchor. The payload is an `AnchorSpec`.
pub fn build_anchors(ctx: &JobCtx, payload: Value) -> Result<Value, JobError> {
    let spec: crate::repository_index::AnchorSpec = serde_json::from_value(payload).map_err(|e| JobError::Permanent(format!("the job is not an anchor spec: {e}")))?;
    let repo = ctx.repository();
    let total = repo.build_anchors(spec.view_id, &spec.hash(), &spec.query()).map_err(retry)?;
    ctx.progress(total, total)?;
    ctx.result(json!({ "rows": total, "anchors": total / crate::repository_index::ANCHOR_STEP as i64 + 1 }))
}

/// Adds the fields of `extra` to the object `into`.
fn merge(into: &mut Value, extra: Value) {
    if let (Some(into), Value::Object(extra)) = (into.as_object_mut(), extra) {
        into.extend(extra);
    }
}
