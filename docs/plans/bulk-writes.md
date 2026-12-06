# Bulk writes at a million rows

```
Title:  A change to every row of a million-row app finishes in minutes, in short transactions, while people keep working.
Risk:   medium
Ask:    None. The targets were approved on 2026-12-04.
IfYes:  Every job that changes many rows writes a batch with a few statements, not a few statements per row. A release-build test proves it at a million rows on every change to the write path.
IfNo:   Reads stay fast at a million rows, but changing a field type, a formula or a label on a big table takes close to an hour.
Checks: Phase 1 adds `million_writes`, a release-build test that seeds 1,000,000 rows and times each bulk job through its real job path.
```

Direction from Johann on 2026-12-01: apps must support a million records, and bulk updates must be fast across many transactions. Paginating is acceptable for core features.

## What exists

- **Reads are proven.** `row-scale.md` phase 6 (`million_rows`) holds a page, a sorted page, a filter, a total and a search inside their limits at 1,000,000 rows. Data layer phase 3b added `million_rows_with_audience`.
- **Bulk jobs already page.** `recalc_field`, `convert_field`, `convert_select_options`, `convert_relation_to_link`, `build_index`, `recompute_flags`, `import_run`, `purge_expired` and the scans read 500 to 1,000 rows at a time by keyset (`id > last`), one transaction per batch.
- **Inside a batch, each row is written alone.** `update_record_in_tx` reads and locks the row, saves it, writes its history, its key, its unit, its audience, its links and its index rows. That is several round trips for each row, so a batch of 1,000 rows is several thousand statements.
- **Nothing measures bulk writes at scale.** The largest write test is `calc_recalc_test` at 200,000 rows in a debug build. It took 310 s on `main`, about 650 rows a second. At that rate a million rows takes about 26 minutes. A release build is faster, but nobody has measured by how much.
- **People change many rows one request at a time.** There is no route that changes many records in one action. A paste or a fill-down in the grid sends one request for each record.

## Standard

- PostgreSQL's own advice for bulk changes: `COPY` for loading, and one set-based statement per batch (`UPDATE ... FROM unnest($1::text[], $2::jsonb[])`) instead of one statement per row. Keyset paging (`WHERE id > $last ORDER BY id LIMIT n`) instead of `OFFSET`.
- Short transactions, so locks are held briefly: a batch commits in well under a second, and a person's single write never waits behind a whole job.
- A job resumes from its last committed batch after a crash. This is the existing job queue's checkpoint (`jobs.md`). It is not a new mechanism.

## Rules for every phase

1. **Measure in release.** Timing tests are `#[ignore]` and run with `cargo test --release -- --ignored`, as `million_rows` does. A debug build measures the compiler, not the system.
2. **A limit never moves.** If a limit fails and the plan is right, paste the plan and the numbers and stop. The decision is Johann's.
3. **Correctness is part of the test.** Every row is changed exactly once. History has one entry per changed row, in the job's batch. Index rows, keys, units and audience rows match the new data. A crash between batches loses nothing and repeats nothing.
4. **The data door stays the only writer.** A batch write is a function of `scaffoldry-data`, as the single-row write is. The architecture audit still holds.
5. **People keep working.** While a bulk job runs, a person's single update stays inside the `million_rows` limit of 50 ms at the 95th percentile.

## Phase 1 — measure

One test file, `million_writes_test.rs`, with tests whose names start with `million_writes`. It seeds the same 1,000,000-row fixture as `million_rows` and times each operation below once, through the job a person's action starts. It reports and has no limits yet.

| Operation | What it reports |
| --- | --- |
| Change a text field to a number on every row (`convert_field`) | Total time, rows per second, batches, the slowest batch |
| Change a formula, so every row's value is written again (`recalc_field`) | The same |
| Make a field sortable, so its index is built (`build_index`) | The same |
| Tag every row of a dataset with a protected category (`recompute_flags`, through a label change) | The same |
| Import 100,000 new rows (`import_run`) | The same |
| Trash 100,000 rows, then purge them (`purge_expired`) | The same |
| A person updates one record 200 times while the formula job runs | The median, the 95th percentile and the slowest |
| Stop the convert job after 10 batches, then start it again | That it finishes, and that no row was converted twice |

It also counts statements for each row written (`pg_stat_statements` or a statement counter in the test), so the cost of the write path is a number, not a guess.

CI runs it in its own job beside `million-rows`, as `million-rows-audience` already runs.

### Phase 1 is measured

Measured on 2026-12-01 at 1,000,000 rows in a release build. The full tables are in `docs/measurements/bulk-writes.md`. The test is two tests in `million_writes_test.rs`, each in its own CI job, because the two together take about an hour: `million_writes_rewrite` (conversion, recalculation, index build, restart) and `million_writes_loads` (flags, import, retention). A conversion of a million rows takes about 42 minutes and a recalculation about 24, so each is cancelled after 150 seconds and projected. The limits are not added.

| Job at 1,000,000 rows | Rows a second | Time for 1,000,000 rows | Slowest batch | Scans a row | Rows written a row |
| --- | --- | --- | --- | --- | --- |
| Convert a field (`convert_field`) | 396 | about 42 min (projected) | 1.9 s | 16.05 | 12.00 |
| Recalculate a formula (`recalc_field`) | 693 | about 24 min (projected) | 2.1 s | 13.13 | 11.02 |
| Build an index (`build_index`) | 1,331 | 12.5 min | 2.3 s | 2.01 | 1.00 |
| Re-tag every row (`recompute_flags`) | 2,569 | 6.5 min | 1.5 s | 2.01 | 1.00 |
| Label floor, one request | 6,897 | 2.4 min, in one transaction | not batched | 0.00 | 1.00 |
| Import 100,000 rows (`import_run`) | 679 | 147 s for 100,000 | 2.1 s | 4.03 | 2.00 |
| Retention, ages 100,000 rows into trash | 321 | 311 s for 100,000, in one transaction | not batched | 13.05 | 7.02 |
| Retention, destroys 100,000 rows | 6,856 | 14.6 s for 100,000 | 0.44 s | 8.01 | 5.00 |

What the counts say about the cost of a row:

- A conversion and a recalculation cost about 16 and 13 statements a row, and write 12 and 11 rows for each row they change. Ten of those writes are the index rows of five fields that did not change, deleted and written again. Phase 2's rule of writing index rows only for the rows whose values changed removes most of that cost.
- The index build, the flags and the label floor write one row a row. Their cost is the size of the table and its indexes. They run at 1,331 to 2,569 rows a second at a million rows and 7,000 to 12,000 at 60,000 rows.
- Nothing is near the proposed 3,500 rows a second except the label floor and the second retention run. Every proposed one-second batch is missed by the convert, recalculate, index and import batches, which take 1.9 to 2.3 s at their slowest. The label floor and the first retention run are single transactions of 145 s and 311 s.
- A person's update while the recalculation ran: median 26.2 ms, 95th percentile 38.4 ms, slowest 170.9 ms, against 24.8, 30.0 and 37.4 ms alone. The 95th percentile is inside the 50 ms limit.
- A job that is killed and started again finishes, with one history entry for each of the 20,000 rows it converted and none twice.

Two defects came out of the checks, and no product code was changed. `import_run` writes rows with no index rows and no formula values (100,000 of 100,000). The retention job ran twice at once, because it renews its lock only between batches and its first run is one transaction of 311 seconds. The test prints each as a `DEFECT` line. The phase that fixes one turns its line into an assertion. Nothing starts `recompute_flags` yet. The label routes change every row inside the request.

## Phase 2 — a batch write in the data door

`scaffoldry_data::records::save_batch` writes a batch of rows in a few statements:

- one `UPDATE ... FROM unnest(...)` for the data and the versions,
- one `INSERT ... SELECT FROM unnest(...)` for the history, under the job's batch id,
- one statement each for index rows, keys, units and audience rows, for the rows whose values changed.

The bulk jobs move to it one by one, each with its phase 1 number before and after. The single-row path stays as it is.

### Phase 2 is done

Measured on 2026-12-01 at 1,000,000 rows in a release build. The tables are in `docs/measurements/bulk-writes.md`.

`scaffoldry_data::records::save_batch` and `insert_batch` write a page of rows in a few statements. The server's `repository_batch` calls them for `convert_field`, `recalc_field` and `import_run`. They keep the rules of the single-row write: the version check, the skip of a write that changes nothing, the stored formulas, one history entry in the job's batch, the notice and the webhooks, the key, the unit column and the audience rows. A row that changes a link, a table with rollups, and a row that moves table still go through the single-row write.

| Job at 1,000,000 rows | Rows a second | Before | Scans a row | Rows written a row | Slowest batch |
| --- | --- | --- | --- | --- | --- |
| `convert_field` | 4,480 | 396 | 2.01 (16.05) | 2.00 (12.00) | 0.81 s (1.9 s) |
| `recalc_field` | 4,502 | 693 | 2.02 (13.13) | 1.01 (11.02) | 1.41 s (2.1 s) |
| `import_run`, 100,000 rows | 3,437 | 679 | 11.01 (4.03) | 7.00 (2.00) | 0.81 s (2.1 s) |

A conversion or a recalculation of a million rows now takes about 3.7 minutes, down from 42 and 24. An import of 100,000 rows takes 29 s, inside the proposed minute. Both are still cut off at 150 s in the test, so the job stays short. Convert and recalculate meet the proposed 3,500 rows a second. The import is at 3,437 and meets its own target of a minute for 100,000 rows. The import writes more rows a row than before because it now writes the five index rows it left out. Phase 1 defect 1 is fixed, and the test asserts it.

The index build and the flag job were already one read and one write for each batch, so they did not move. Their cost is the size of the table. They run at 1,396 and 2,805 rows a second, which takes 12 and 6 minutes. Both miss the proposed 5 minutes, so phase 3 needs a decision on them before it adds limits. The retention job is not touched, and defect 2 remains.

## Phase 3 — every bulk job is batched, and the test goes through the API

Direction from Johann on 2026-12-04: the targets are approved, the index build and the flag job are batched before the limits, and the test goes through the API, not direct database writes.

- **The index build and the flag job write a page in a few statements.** A label change on a dataset queues the flag job, which pages through the rows. It no longer rewrites the whole table inside the request.
- **The test writes only through the API.** It loads its million rows through the import routes, changes labels through the label routes, and ages rows through a retention policy set through the admin routes. It reads the database only to check results. A job the scheduler starts, such as retention, is queued the way the scheduler queues it. Stopping a worker's connection is a fault the test injects, not a data write.

### Phase 3 is done

Measured on 2026-12-04 at 1,000,000 rows in a release build, twice. The tables are in `docs/measurements/bulk-writes.md`.

The index build and the flag job read each page through the paging index and write it in one statement. The slowness was a statement that ordered by a column the page also returned as text, so the database sorted the whole table for every page.

| Job at 1,000,000 rows | Rows a second | Time | Slowest batch |
| --- | --- | --- | --- |
| `build_index` | 11,003 (1,396) | 91 s (716 s) | 0.51 s (2.5 s) |
| `recompute_flags` | 5,993 (2,805) | 167 s (357 s) | 4.65 s (1.4 s) |

Both meet 3,500 rows a second. `build_index` keeps every batch under a second. `recompute_flags` does not: three of 500 batches took a second or more. Other jobs show the same stalls, and the database started 1,069 checkpoints because its log filled. Phase 4 decides whether to raise that limit in the CI database.

A label change marks the table as behind, queues one `recompute_flags` job for it, and returns. The floor route took 138 s and now takes under 11 ms. Every reader of the stored flag treats every row of a table that is behind as protected, and a job that fails or is cancelled leaves the table protected. The test `bulk_writes_phase3_test` shows this through the API.

`million_writes` writes only through the API. The rows come from ten import files, the label change and the retention policy are routes, and the restart test waits for a real lock expiry. It still queues `purge_expired` the way the scheduler does, and still cuts the worker's connection. The 150 s cutoff is gone.

What phase 4 faces, at a million rows that an import made: convert and recalculate run at 3,175 and 3,346 rows a second, import at 1,188 (84 s for 100,000 rows), and a person's update has a p95 of 111.7 ms while the recalculation runs. The retention job still runs twice.

## Phase 4 — the limits

The approved limits in "The targets" are added to `million_writes`. A run that passes them is recorded in `docs/measurements/`.

### Phase 4 is done in code, and not yet shown at a million rows

The limits are hard assertions in `million_writes_test.rs`, each next to its operation, and a failed limit prints `LIMIT FAILED` after the report and fails the test. Four fixes are in: time-ordered record ids (36 characters: `rec_`, 12 hex digits of milliseconds, 20 hex digits of randomness), a writer guard that asks first whether any connection names the app (migration 0128), convert and recalc in two id ranges, and a retention first run in pages of 100 rows (the double run is fixed). The measurements are in `docs/measurements/bulk-writes.md`.

What remains:
- **The four legs at 1,000,000 rows have not run.** The session's disk could not hold a 7.2 GB database. Run each leg on a machine with 20 GB free, and read the CI time of each against the 37 minute budget.
- **Batches of 1 s or more: root cause found, fix in, not yet shown on CI.** CI at 1,000,000 rows showed slowest batches of 1.9 to 2.5 s. The cause is the GIN pending list emptying inside a page's transaction. The jobs now empty it between pages (`pace.rs`, every 4,000 rows) and size batches by time (250 ms target, shrink only). At 300,000 rows no batch took 1 s, and the slowest fell from 936 to 380 ms on convert. The CI run is the test.
- **A person's PATCH during a job: p95 limit of 50 ms not shown.** CI measured 252.9 ms during `recalc_field` and 17.1 ms alone, so the PATCH is not the cost: its commit waits on WAL fsync during checkpoint syncs, which a job causes by writing 8 to 12 KB of WAL per row. After the fix the largest PATCH fell from 290 to 601 ms to 85 to 246 ms, and p95 was 43 to 45 ms over 240 samples, but one 39-sample run gave 73.8 ms. If CI still fails, raise `max_wal_size` on the CI database (an environment change), not the limit.
- The database settings in `deploy/docker-compose.yml` (cache, `max_wal_size`) went in after CI failed again. CI at head 18b876d: a person's PATCH p95 during recalc 56.7 ms (limit 50), convert's slowest batch 1,137.7 ms (1 over), recompute_flags' slowest batch 1,532 ms (4 over). The PATCH waits in `COMMIT` for the log flush that the job's own commits also wait for.
- **Asynchronous commit for job batches (`SET LOCAL synchronous_commit = off`, `pace::async_commit`).** In for the two retention batches, where the progress marker is in the batch's transaction. Not in for convert, recalc, index, flags and import: their checkpoint is a separate write after the batch, so it waits for a decision. Options: accept that the log is written in order (a durable checkpoint implies its batch is durable), or move the checkpoint into the batch's transaction.
- The retention report now counts batches of 1 s or more.
- A larger `gin_pending_list_limit` would slow search, and was not changed.

## Phase 5 — changing many rows in one action

A person can change one field on many rows at once: a fill-down, a paste, or "set this field on every row of this filter". It is a job with progress, built on phase 2. It respects row rules, field rules and category gates, row by row. It can be undone as one batch, using the existing history undo. Up to an agreed size it runs at once. Above that it pages.

## The targets

Johann approved these on 2026-12-04. Phase 4 adds them.

| Operation at 1,000,000 rows | Proposed limit |
| --- | --- |
| Convert, recalculate, index or re-tag every row | Under 5 minutes, at least 3,500 rows a second |
| Import 100,000 rows | Under 1 minute |
| One batch transaction | Under 1 second |
| A person's single update while a bulk job runs (p95) | 50 ms, the existing limit |

## Enterprise objections

| Objection | Answer |
|---|---|
| Set-based writes skip the checks the single-row path makes | `save_batch` is in the data door and writes the same history, keys, units, audience and index rows. Phase 2 tests compare a batch write with the same rows written one at a time, field by field. |
| A long job locks the table | Each batch is one short transaction on the rows it names. Phase 1 measures a person's update during the job, and phase 4 holds it to 50 ms. |
| A crash halfway leaves half a change | The job resumes from its last committed batch. Phase 1 stops a job and restarts it, and checks that no row is changed twice. |
| A test that writes straight to the database proves nothing about the product | From phase 3 the test writes only through the API: imports, label changes, retention policies and record edits. It reads the database only to check results. |
| Release-build numbers flatter the system | Production runs the release build. The debug build is only for development. |
| A million rows is not the largest app | A million is the first target. Phase 1 reports rows per second, so a larger table can be estimated before it is measured. |
