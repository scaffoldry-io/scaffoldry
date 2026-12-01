# Bulk writes at a million rows

```
Title:  A change to every row of a million-row app finishes in minutes, in short transactions, while people keep working.
Risk:   medium
Ask:    Approve the targets in "The targets". Phase 1 only measures, so it can start now.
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

## Phase 2 — a batch write in the data door

`scaffoldry_data::records::save_batch` writes a batch of rows in a few statements:

- one `UPDATE ... FROM unnest(...)` for the data and the versions,
- one `INSERT ... SELECT FROM unnest(...)` for the history, under the job's batch id,
- one statement each for index rows, keys, units and audience rows, for the rows whose values changed.

The bulk jobs move to it one by one, each with its phase 1 number before and after. The single-row path stays as it is.

## Phase 3 — the limits

Once phase 2 has numbers, the limits in "The targets" are added to `million_writes`. A run that passes them is recorded in `docs/measurements/`.

## Phase 4 — changing many rows in one action

A person can change one field on many rows at once: a fill-down, a paste, or "set this field on every row of this filter". It is a job with progress, built on phase 2. It respects row rules, field rules and category gates, row by row. It can be undone as one batch, using the existing history undo. Up to an agreed size it runs at once. Above that it pages.

## The targets

These are proposals. They need Johann's approval before phase 3 adds them.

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
| A long job locks the table | Each batch is one short transaction on the rows it names. Phase 1 measures a person's update during the job, and phase 3 holds it to 50 ms. |
| A crash halfway leaves half a change | The job resumes from its last committed batch. Phase 1 stops a job and restarts it, and checks that no row is changed twice. |
| Release-build numbers flatter the system | Production runs the release build. The debug build is only for development. |
| A million rows is not the largest app | A million is the first target. Phase 1 reports rows per second, so a larger table can be estimated before it is measured. |
