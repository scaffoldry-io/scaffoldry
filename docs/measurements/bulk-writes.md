# Bulk writes at a million rows: phase 1

Date: 2026-12-01. PostgreSQL 16.15 with its stock settings (`fsync` on, `shared_buffers` 128 MB, one cluster, one server process for the app). 4 cores, 15 GiB of memory, release build of the test. The CI database image is PostgreSQL 17 with the same defaults.

Two tests ran, one after the other, on this machine. Each seeds its own 1,000,000 rows of 32 fields (5 indexed), as `million_rows` does. The seed took 301 s and 300 s. Each operation ran once, started the way a person's action starts it, on a runner with two workers.

- `million_writes_rewrite` took 1,523 s (25.4 minutes).
- `million_writes_loads` took 1,644 s (27.4 minutes).

Both passed. A build of the test took 4.5 minutes here. At the 10 minutes CI has taken for the build, each job takes about 35 to 37 minutes, inside the 45 it is given.

Nothing here is a limit. Phase 3 adds limits, after phase 2 has made the jobs faster.

## What the first run says

At today's speed, a conversion of a million rows takes about 42 minutes and a recalculation about 24. Neither fits a CI job that has to seed the table first. Each runs for 150 seconds and is cancelled through the cancel a person has. Every row it passed is checked in full, and the time for a million rows is worked out from its speed. A run that finishes the job in 150 seconds is checked the same way.

Convert, recalculate, index and re-tag run 1.4 to 8.8 times slower than the 3,500 rows a second the plan proposes. The import takes 147 s for 100,000 rows, where the plan proposes a minute. Three jobs are slower at a million rows than at 60,000 rows. The 60,000-row figures are from development runs of the same test:

| Job | Rows a second at 60,000 rows | Rows a second at 1,000,000 rows |
| --- | --- | --- |
| `build_index` | 10,570 to 11,845 | 1,331 |
| `recompute_flags` | 7,234 to 7,562 | 2,569 |
| `import_run` (6,000 rows in the development runs, 100,000 rows here) | 771 to 803 | 679 |
| `convert_field` | 395 to 439 | 396 |
| `recalc_field` | 695 to 755 | 693 |

The two jobs that rewrite whole rows keep one speed at both sizes. The two that mostly read the table and add one row to an index, or flip one flag, slow down a great deal. At a million rows the table and its indexes no longer fit in the 128 MB of shared buffers. This is a guess from the two sizes. It was not isolated.

## What the counts say about the cost of a row

Statements are not counted with `pg_stat_statements`. The extension has to be in `shared_preload_libraries`, and neither this database nor the CI one loads it. The test reads the database's own counters before and after each job, once they settle: `pg_stat_database`, `pg_stat_user_tables` and `pg_stat_wal`. Two numbers carry the meaning:

- Scans a row. Every statement that finds a row by its key, or locks it, starts one scan, so scans a row is a floor for statements a row. It counts one scan for each table or index a statement reads, so a statement that reads two counts twice.
- Rows written a row. Every row inserted, updated or deleted in any table, divided by the rows the job passed.

The transaction count is printed too. It holds the job's own bookkeeping and whatever else the server runs in the meantime, about 30 for each batch of a conversion, so it says little about the job.

| Job | Scans a row | Rows written a row | Where the writes go |
| --- | --- | --- | --- |
| `convert_field` | 16.05 | 12.00 | 1 record, 1 history entry, 5 index rows deleted and 5 written again |
| `recalc_field` | 13.13 | 11.02 | 1 record, 5 index rows deleted and 5 written again, no history |
| `build_index` | 2.01 | 1.00 | 1 index row |
| `recompute_flags` | 2.01 | 1.00 | 1 record |
| `import_run` | 4.03 | 2.00 | 1 record, 1 history entry, no index row |
| `purge_expired`, first run | 13.05 | 7.02 | 1 record updated, 1 history entry, 5 index rows deleted |
| `purge_expired`, second run | 8.01 | 5.00 | 1 record, 1 history entry, 3 rows in other tables deleted |

Each batch commits once for 500 to 2,000 rows, so the cost of a row is the statements inside the batch:

1. `convert_field` and `recalc_field` write about 12 rows and run about 16 statements for each row they change. Ten of the twelve writes are the five index rows of fields the job did not change, deleted and written again. A batch write that skips the index rows of unchanged values removes most of the writes. It would also cut the log written (17.7 KB a row for a conversion).
2. `build_index`, `recompute_flags` and the label floor write one row for each row, which is the least they can. They are still slow at a million rows, so for these the cost is the size of the table and its indexes, and not the number of statements.
3. `import_run` costs 4 scans a row and writes 2 rows. That is cheap because it does not write the index rows. See the first defect below.

## Defects the checks found

These are in the product. The test prints each as a `DEFECT` line and does not assert it. The phase that fixes it turns the line into an assertion. No product code was changed.

1. **`import_run` writes rows with no index rows and no formula values.** It builds its write context with `WriteCtx::new` and sets neither `index_fields` nor `formulas`. Of 100,000 imported rows, all 100,000 had no index row for any of the 5 indexed fields (500,000 missing), and all 100,000 had no value in the formula field. A sort or an indexed filter on an indexed field leaves them out. The history, the record and the count are right. This was the same at 6,000 rows.
2. **The retention job ran twice.** `purge_expired` took a lock of 60 seconds, and renews it only between batches. Its first run of a policy with a maximum age trashes every aged row in one transaction. With 100,000 rows that took 311 seconds, so the lock ran out, the recovery pass gave the job back to the queue, and a second worker took it (attempts: 2). Every other check on that run still held. It would not at a larger size, and two workers on one run is not safe to rely on.

## Findings that are not defects

- Nothing starts `recompute_flags`. Its handoff note says so, and no route or service enqueues it. A label change that raises protection (the dataset floor route, a tag change, the labels route) runs one statement over the whole table in the request: 145 s for 1,000,000 rows, one transaction holding a million row locks. The test starts the job by hand to measure it.
- There is no way to trash many records at once. The delete route ran 47 transactions and 38 scans for each record, and 26.5 ms at the median. At that speed 100,000 records take 45 minutes. The test trashes 200 by hand and ages 100,000 into trash through a retention policy with a maximum age, the one bulk path there is.
- A job that is killed re-reads the batch it was in. The restart test killed the worker with 5,500 of 20,000 rows converted, while the checkpoint said 5,000. The 500 rows after the checkpoint had been committed. The second attempt read them again, found them already numbers, and wrote nothing for them. The history holds 20,000 entries for 20,000 rows. This is safe for a conversion because converting a number is a no-op. It is a property of each job, and phase 2 must keep it for the jobs it moves.

## The printed tables

### `million_writes_rewrite`

```
million_writes_rewrite: 1000000 rows, 32 fields, 5 indexed. One run of each. No timing is limited in this phase.
| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| convert_preview of t1 (reads every row, writes none) | 1000000 | 4.0 s | 247723 | 39 | 100.6 ms | 101.1 ms | 0.00 | 0.00 | 0.00 | 0 |
| convert_field: text to number (cancelled after 150.1 s) | 59500 | 150.1 s | 396 | 119 | 1208.8 ms | 1917.3 ms | 0.06 | 16.05 | 12.00 | 17749 |
| recalc_field: formula rewritten (cancelled after 151.5 s) | 105000 | 151.5 s | 693 | 105 | 1408.9 ms | 2123.8 ms | 0.15 | 13.13 | 11.02 | 18171 |
| build_index: one field, every row | 1000000 | 751.2 s | 1331 | 500 | 1716.0 ms | 2324.6 ms | 0.02 | 2.01 | 1.00 | 3053 |
| convert_preview of t2 (reads every row, writes none) | 20000 | 0.3 s | 78327 | 2 | 100.8 ms | 100.8 ms | 0.01 | 0.00 | 0.00 | 0 |
| convert_field of the second table, after a restart | 14500 | 22.5 s | 644 | 30 | 707.0 ms | 908.9 ms | 0.04 | 6.03 | 2.00 | 1882 |

million_writes_rewrite: rows inserted, updated and deleted, by table, over each run
| Operation | dataset_records (ins / upd / del) | record_history | record_index | jobs | other tables |
| --- | --- | --- | --- | --- | --- |
| convert_preview of t1 (reads every row, writes none) | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 1 / 1005 / 0 | 0 |
| convert_field: text to number (cancelled after 150.1 s) | 0 / 59500 / 0 | 59500 / 0 / 0 | 297500 / 0 / 297500 | 1 / 249 / 0 | 8 |
| recalc_field: formula rewritten (cancelled after 151.5 s) | 0 / 105200 / 0 | 200 / 0 / 0 | 526000 / 0 / 526000 | 0 / 221 / 0 | 2 |
| build_index: one field, every row | 0 / 0 / 0 | 0 / 0 / 0 | 1000000 / 0 / 0 | 1 / 1041 / 0 | 10 |
| convert_preview of t2 (reads every row, writes none) | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 1 / 25 / 0 | 0 |
| convert_field of the second table, after a restart | 0 / 14500 / 0 | 14500 / 0 / 0 | 0 / 0 / 0 | 0 / 67 / 0 | 1 |

convert_field: text to number (cancelled after 150.1 s): 59500 of 1000000 rows in 150.1 s, which is 396 rows a second, so 1000000 rows take about 42 min (2522.5 s)
recalc_field: formula rewritten (cancelled after 151.5 s): 105000 of 1000000 rows in 151.5 s, which is 693 rows a second, so 1000000 rows take about 24 min (1442.6 s)
million_writes_rewrite: restart: the worker was killed with 5500 of 20000 rows converted (progress 5000, checkpoint {"done":5000,"after":"rec-writes-948503ef-t2-00005000"}). The second attempt converted the other 14500 and finished. History holds 20000 entries for 20000 rows, so no row was converted twice.
million_writes_rewrite: one person updating one record 200 times, each a PATCH through the API, before and during the recalculation:
| When | Updates | Median | p95 | Slowest |
| --- | --- | --- | --- | --- |
| alone, before the job | 200 | 24.8 ms | 30.0 ms | 37.4 ms |
| while the job ran | 194 | 26.2 ms | 38.4 ms | 170.9 ms |
| all of the second 200 | 200 | 26.1 ms | 38.4 ms | 170.9 ms |
million_writes_rewrite: the whole test took 1523.5 s
```

The recalculation's row of counts includes the person's 200 updates, which wrote 200 records, 200 history entries and 1,000 index rows. The rows of a cancelled job are the rows it passed. The 150 seconds is a time box that lets the job fit CI. It is not a limit on the job.

### `million_writes_loads`

```
million_writes_loads: 1000000 rows, 32 fields, 5 indexed. One run of each. No timing is limited in this phase.
| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| label-floor route: protected category on every row (one request) | 1000000 | 145.0 s | 6897 | 1 | n/a | n/a | 0.00 | 0.00 | 1.00 | 5860 |
| recompute_flags: raise the flag on every row | 1000000 | 389.3 s | 2569 | 500 | 704.4 ms | 1512.6 ms | 0.01 | 2.01 | 1.00 | 6154 |
| import_run: 100,000 rows from a file | 100000 | 147.3 s | 679 | 100 | 1411.5 ms | 2120.9 ms | 0.03 | 4.03 | 2.00 | 9053 |
| purge_expired, first run: ages 100,000 rows into trash, in one transaction | 100000 | 311.5 s | 321 | 0 | n/a | n/a | 0.07 | 13.05 | 7.02 | 8707 |
| purge_expired, second run: destroys 100,000 trashed rows | 100000 | 14.6 s | 6856 | 93 | 110.4 ms | 442.7 ms | 0.01 | 8.01 | 5.00 | 3217 |

million_writes_loads: rows inserted, updated and deleted, by table, over each run
| Operation | dataset_records (ins / upd / del) | record_history | record_index | jobs | other tables |
| --- | --- | --- | --- | --- | --- |
| label-floor route: protected category on every row (one request) | 0 / 1000000 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 2 |
| recompute_flags: raise the flag on every row | 0 / 1000000 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 1 / 1024 / 0 | 0 |
| import_run: 100,000 rows from a file | 100000 / 0 / 0 | 100000 / 0 / 0 | 0 / 0 / 0 | 2 / 213 / 0 | 107 |
| purge_expired, first run: ages 100,000 rows into trash, in one transaction | 0 / 100000 / 200 | 100000 / 0 / 200 | 0 / 0 / 500000 | 1 / 6 / 0 | 1209 |
| purge_expired, second run: destroys 100,000 trashed rows | 0 / 0 / 100000 | 0 / 0 / 100000 | 0 / 0 / 0 | 1 / 3 / 0 | 300004 |

million_writes_loads: DELETE route: 200 records trashed one request each in 5.4 s (median 26.5 ms, p95 34.4 ms, slowest 58.8 ms). At that speed 100000 records take 45 min. Each request ran 47 transactions and 38 scans.
million_writes_loads: DEFECT: import_run writes rows with no index rows (500000 missing over five fields, for 100000 rows) and no formula value (100000 rows), because its write context names neither index fields nor formulas.
million_writes_loads: DEFECT: the retention job ran 2 times. It holds its lock for 60 seconds, renews it only between batches, and this run was one transaction of 311 seconds, so a second worker took the job over while it ran.
million_writes_loads: the whole test took 1644.2 s
```

The first run of the retention job also destroyed the 200 records trashed by hand (200 rows deleted, 200 history entries deleted). The batch counts of a job that does not report progress, such as the first retention run, read 0.

## What each check asserted, and held

For every operation the test asserted, and the run passed:

- the job ran once (attempts 1), except the two defects above, and the restart, where it ran twice by design
- `dataset_records` was updated, inserted or deleted exactly as many times as the job passed rows, by the table's own counters
- a conversion: every row it passed holds a number, equal to the text it was, at version 2, and every other row is untouched at version 1; history holds one entry for each converted row in the job's batch, and no row twice
- a recalculation: every row it passed holds the new formula's value, the rows it did not reach hold the old, and the one row the person had already written was not written again
- an index build: one index row for each row, the field is `ready`, and every row's index rows for all six indexed fields hold what its data holds, after the conversion, the recalculation and the person's updates
- the flags: every row is raised once, and the floor route flagged every row
- the import: 100,000 rows inserted, one `create` history entry for each
- the retention job: every aged row is in trash with one history entry, then every trashed row is destroyed with its history, the certificate counts them, and every seeded row that is left has the index rows it had
- the restart: the job finished on its second attempt, every row is a number at version 2, and history holds one entry for each of the 20,000 rows

# Bulk writes at a million rows: phase 2

Date: 2026-12-01. The same machine, the same database settings and the same two tests as phase 1. The tests are `million_writes_rewrite` and `million_writes_loads`. Each seeds 1,000,000 rows of 32 fields (5 indexed) and ran once, in a release build.

What changed: `convert_field`, `recalc_field` and `import_run` write a page of rows in a few statements, through `scaffoldry_data::records::save_batch` and `insert_batch`. They write index rows only for the fields whose value changed. `import_run` also writes the index rows and formula values it left out before.

- `million_writes_rewrite` took 1,405 s (23.4 minutes). It took 1,523 s in phase 1.
- `million_writes_loads` took 1,298 s (21.6 minutes). It took 1,644 s in phase 1.

Both passed. The seed took 247 s and 251 s. The `million-writes-loads` CI job took 42 min 53 s of its 45 minutes on `main`. This test is 346 s shorter here, so the job should take about 37 minutes. That is an estimate. Local times do not predict CI times. No timeout was changed.

Nothing here is a limit. Phase 3 adds limits.

## Before and after

The numbers in brackets are phase 1. The cancelled runs are the first 150 s of the job, as in phase 1.

| Job at 1,000,000 rows | Rows a second | Time for 1,000,000 rows | Slowest batch | Scans a row | Rows written a row |
| --- | --- | --- | --- | --- | --- |
| `convert_field` | 4,480 (396) | 223 s, projected (about 42 min) | 0.81 s (1.9 s) | 2.01 (16.05) | 2.00 (12.00) |
| `recalc_field` | 4,502 (693) | 222 s, projected (about 24 min) | 1.41 s (2.1 s) | 2.02 (13.13) | 1.01 (11.02) |
| `convert_field`, after a restart | 11,817 (644) | not projected | 0.10 s (0.9 s) | 2.22 (6.03) | 2.21 (2.00) |
| `import_run`, 100,000 rows | 3,437 (679) | 29 s for 100,000 (147 s) | 0.81 s (2.1 s) | 11.01 (4.03) | 7.00 (2.00) |
| `build_index` | 1,396 (1,331) | 716 s (751 s) | 2.5 s (2.3 s) | 2.01 (2.01) | 1.00 (1.00) |
| `recompute_flags` | 2,805 (2,569) | 357 s (389 s) | 1.4 s (1.5 s) | 2.01 (2.01) | 1.00 (1.00) |
| Label floor, one request | 7,232 (6,897) | 138 s (145 s) | not batched | 0.00 | 1.00 |
| Retention, ages 100,000 rows into trash | 471 (321) | 212 s (311 s) | not batched | 13.05 | 7.02 |
| Retention, destroys 100,000 rows | 9,682 (6,856) | 10 s (15 s) | 0.22 s (0.44 s) | 8.01 | 5.00 |

What the counts say:

- A conversion now writes 2 rows for each row it changes: the record and its history entry. Before it wrote 12. The ten index rows of fields that did not change are gone. The log written fell from 17,749 bytes a row to 7,007.
- A recalculation writes 1 row for each row it changes, the record. The 1.01 includes the person's 200 updates. The job wrote no index row, because the formula field `calc` is not one of the five indexed fields. The 1,000 index rows written and deleted are the person's 200 updates. Before, it wrote 10 index rows for each row, for fields that had not changed.
- `build_index`, `recompute_flags`, the label floor and the retention job did not change in this phase. The index build and the flag job already ran one read and one write for each batch. Their small differences are noise between two runs.
- The import costs more statements and rows for each row than before, and runs five times faster. It now writes the five index rows for each row (500,000 in all) that it left out in phase 1.
- Retention looks faster, and its first run still took 212 s in one transaction. The retention code did not change. The delete route took a median of 13.4 ms here and 26.5 ms in phase 1, and its code did not change either, so the machine was quieter. Do not read it as a gain.

## A person's update while the recalculation ran

| When | Updates | Median | p95 | Slowest |
| --- | --- | --- | --- | --- |
| alone, before the job (phase 1) | 200 | 24.8 ms | 30.0 ms | 37.4 ms |
| while the job ran (phase 1) | 194 | 26.2 ms | 38.4 ms | 170.9 ms |
| alone, before the job | 200 | 21.7 ms | 28.8 ms | 38.8 ms |
| while the job ran | 193 | 24.4 ms | 44.3 ms | 401.5 ms |

The 95th percentile is inside the 50 ms limit, with less room than before. The job writes 10 times as many rows a second, so a person's update waits behind a locked page more often. A page of 1,000 rows held its locks for up to 1.4 s, and the slowest update, 401.5 ms, was probably one that waited for such a page. This was not isolated. A smaller page for `recalc_field` would shorten the wait. It was not changed, because batch size belongs with the limits of phase 3.

## The cutoff

A conversion needs 223 s for a million rows, and a recalculation 222 s. The cutoff is 150 s, so each is still cut off about 73 s short. The cutoff stays at 150 s. Removing it adds about 144 s to `million_writes_rewrite`, to about 26 minutes here. With the 10-minute build that is about 36 minutes in CI, with 9 minutes of the 45 to spare. That is too little room to call comfortable on a runner that may be slower. Phase 3 can remove the cutoff once the CI time of the job is known.

## Defects

1. **Fixed.** `import_run` wrote rows with no index rows and no formula values. The job now reads the table's write context from the live app for each page, as a request does: its indexed fields, formulas, links, rollups and webhooks. The test asserts that all 100,000 imported rows have an index row for each of the five indexed fields and a formula value.
2. **Remains.** The retention job ran twice again (attempts: 2). Its first run is one transaction of 212 s, longer than its 60 s lock. This phase does not touch it.

## What the tests prove about the rules

`bulk_writes_rules_test` makes the same edits to two groups of rows: one at a time through the API, and as one page through `update_records_in_tx`. It compares data, version, history, index rows, key rows, audience rows and the notice. It also checks a version that moved, a trashed row, a key another row holds, a unit that is not on the list, and a row that changes a link. `bulk_writes_phase2_test` runs the three jobs on a small table with a declared key, an audience field, a formula and indexed fields. It checks that only the changed fields' index rows are written, by the physical row of every index, key and audience row. `data_door_test` checks `save_batch` and `insert_batch` in the data crate.

## The printed tables

### `million_writes_rewrite`

```
| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| convert_preview of t1 (reads every row, writes none) | 1000000 | 3.2 s | 315496 | 31 | 100.5 ms | 100.9 ms | 0.00 | 0.00 | 0.00 | 0 |
| convert_field: text to number (cancelled after 150.1 s) | 672500 | 150.1 s | 4480 | 1031 | 100.7 ms | 806.8 ms | 0.02 | 2.01 | 2.00 | 7007 |
| recalc_field: formula rewritten (cancelled after 151.0 s) | 680000 | 151.0 s | 4502 | 677 | 201.1 ms | 1410.4 ms | 0.03 | 2.02 | 1.01 | 6733 |
| build_index: one field, every row | 1000000 | 716.4 s | 1396 | 500 | 1711.5 ms | 2524.1 ms | 0.01 | 2.01 | 1.00 | 3134 |
| convert_preview of t2 (reads every row, writes none) | 20000 | 0.3 s | 78383 | 2 | 100.7 ms | 100.7 ms | 0.01 | 0.00 | 0.00 | 0 |
| convert_field of the second table, after a restart | 14500 | 1.2 s | 11817 | 12 | 100.5 ms | 100.8 ms | 0.02 | 2.22 | 2.21 | 4022 |
```

The restart window counts 16,000 row updates for 14,500 rows. The job is fast enough now that the killed runner is probably still finishing its last page when the count starts. The checks held: the job finished on its second attempt, every row is a number at version 2, and history holds 20,000 entries for 20,000 rows.

### `million_writes_loads`

```
| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| label-floor route: protected category on every row (one request) | 1000000 | 138.3 s | 7232 | 1 | n/a | n/a | 0.00 | 0.00 | 1.00 | 5860 |
| recompute_flags: raise the flag on every row | 1000000 | 356.5 s | 2805 | 500 | 606.3 ms | 1422.6 ms | 0.01 | 2.01 | 1.00 | 6078 |
| import_run: 100,000 rows from a file | 100000 | 29.1 s | 3437 | 100 | 301.6 ms | 805.2 ms | 0.01 | 11.01 | 7.00 | 17796 |
| purge_expired, first run: ages 100,000 rows into trash, in one transaction | 100000 | 212.4 s | 471 | 0 | n/a | n/a | 0.05 | 13.05 | 7.02 | 8226 |
| purge_expired, second run: destroys 100,000 trashed rows | 100000 | 10.3 s | 9682 | 73 | 107.4 ms | 215.8 ms | 0.01 | 8.01 | 5.00 | 3944 |
```

# Bulk writes at a million rows: phase 3

Date: 2026-12-04. The same machine and the same database settings as phases 1 and 2. The tests are `million_writes_rewrite` and `million_writes_loads`, run twice each in a release build.

What changed:

- The index build and the flag job read each page through the paging index. Before, they ordered by a column that the page also returned as text, so the database read and sorted the whole table for every page. The statement was wrong, not the batch size.
- A label change no longer sets every flag in its request. It marks the table as behind, queues one `recompute_flags` job, and returns.
- The tests go through the API only. The million rows come from ten import files. The label change, the settings and the retention policy are routes. No test writes app data with SQL.
- The 150 s cutoff on the conversion and the recalculation is gone.

Nothing here is a limit. Phase 4 adds limits.

## Before and after

The numbers in brackets are phase 2. Run 1 and run 2 are two runs of the same test.

| Job at 1,000,000 rows | Rows a second | Time for 1,000,000 rows | Slowest batch | Batches of 1 s or more | Scans a row |
| --- | --- | --- | --- | --- | --- |
| `build_index`, run 2 | 11,003 (1,396) | 91 s (716 s) | 0.51 s (2.5 s) | 0 | 2.00 (2.01) |
| `build_index`, run 1 | 11,338 | 88 s | 0.81 s | not counted | 2.00 |
| `recompute_flags`, run 2 | 5,993 (2,805) | 167 s (357 s) | 4.65 s (1.4 s) | 3 of 500 | 1.99 (2.01) |
| `recompute_flags`, run 1 | 6,164 | 162 s | 3.64 s | not counted | 1.93 |
| Label floor route | writes no row | 8.9 ms and 10.5 ms (138 s) | one request | | |

Both jobs meet 3,500 rows a second. `build_index` also keeps every batch under one second. `recompute_flags` does not: three of its 500 batches took one second or more in run 2, and the slowest took 4.65 s. The median batch is 0.2 s. See "Slow batches" below.

Scans a row did not move, because the counter counts scans started. Before, each page was one scan that read the whole table, and it counted once. The cost was in the sort, and the counter does not see it. The test `the_page_statements_of_the_index_build_and_the_flag_job_use_the_paging_index` asks the database for each statement's plan and fails if the statement sorts the table. The old statement, planned by hand, sorts every row of the app and does not use the paging index.

## The label routes

The label routes now return once the label is saved. The floor route took 138 s at a million rows. It takes under 11 ms and writes no row.

A table that is behind counts as protected. Every reader of the stored flag treats every row of the table as flagged until the job has finished. That covers the record list and the single read, and the button decision. A job that fails or is cancelled leaves the table protected.

The test `until_the_job_has_run_every_row_of_the_table_reads_as_protected` shows it through the API. The test `million_writes_loads` shows it at a million rows: the route returned in 8.9 ms, and a read of the last row said it was protected while no stored flag had changed.

## Loading a million rows through the API

| | Seed by SQL (phase 2) | Ten import files (phase 3) |
| --- | --- | --- |
| Time to load 1,000,000 rows | 247 s and 251 s | 567 s, 608 s, 626 s and 630 s |
| One file of 100,000 rows | | 34 s for the first, 71 to 82 s for the tenth |

The import gets slower as the table grows, from about 2,900 rows a second to about 1,300. An imported row has a random id, so each insert touches a random page of the primary key and the index tables. A SQL seed inserts ids in order. This is a defect for a later phase, not for this one.

## Jobs on rows that an import made

The rows now come from an import, and the other jobs ran slower than on the SQL seed. The cause is probably the same. The jobs walk the rows by creation time and id, and an imported row has a random id, so a batch touches heap pages in random order. The log written for each row is about three times as large. This is the likely cause. It was not isolated.

| Job at 1,000,000 rows, run 2 | Rows a second | Time | Slowest batch | Batches of 1 s or more | WAL bytes a row |
| --- | --- | --- | --- | --- | --- |
| `convert_field` | 3,175 (4,480) | 315 s (223 s projected) | 14.1 s (0.81 s) | 35 | 24,244 (7,007) |
| `recalc_field` | 3,346 (4,502) | 299 s (222 s projected) | 7.6 s (1.41 s) | 56 | 20,050 (6,733) |
| `import_run`, 100,000 rows | 1,188 (3,437) | 84 s (29 s) | 2.8 s (0.81 s) | 30 | 83,108 (17,796) |
| Retention, ages 100,000 rows into trash | 425 (471) | 235 s (212 s) | not batched | | |
| Retention, destroys 100,000 rows | 8,354 (9,682) | 12 s (10 s) | 0.32 s (0.22 s) | 0 | |

Convert and recalculate miss 3,500 rows a second on rows that an import made. Import misses its minute for 100,000 rows. Phase 4 meets these with the limits in view.

## Slow batches

Batches of one second or more are not special to the flag job. The conversion had 35, the recalculation 56 and the import 30, and one lone person's update took 10.5 s in run 1. The database counted 1,069 checkpoints started by the size of the log, against 4 started by the clock, since it was last started. The log limit is the default of 1 GB. The flag job writes about 7 GB of log for a million rows, so it crosses that limit about seven times. A checkpoint that writes a gigabyte stalls the commits that wait for it. This fits what was seen. It was not measured batch by batch. A larger log limit in the CI database would probably remove most of the slow batches. That is a change to the database, not to the job, and phase 4 should decide it.

## A person's update while the recalculation ran

| When | Updates | Median | p95 | Slowest |
| --- | --- | --- | --- | --- |
| alone, before the job (phase 2) | 200 | 21.7 ms | 28.8 ms | 38.8 ms |
| while the job ran (phase 2) | 193 | 24.4 ms | 44.3 ms | 401.5 ms |
| alone, before the job, run 2 | 200 | 26.2 ms | 31.5 ms | 44.4 ms |
| while the job ran, run 2 | 200 | 26.5 ms | 111.7 ms | 1,070 ms |

The 95th percentile during the job is over the 50 ms limit that phase 4 sets. In run 1 the recalculation was cut off at 150 s, and the p95 was 63.6 ms with a slowest update of 1,162 ms. The job ran for the whole of run 2, so the updates now overlap a job that is five times as long as before. The cause is probably the same stalls as above.

## The cutoff

The cutoff is gone. A conversion took 315 s and a recalculation 299 s, and the test took 1,494 s (24.9 minutes), up from 1,123 s with the cutoff.

CI history on `main` on 2026-12-03 shows each job's test step took 379 s more than the test (rewrite) and 244 s more (loads) in phase 2. With those, the full runs should take about 31 and 30 minutes of the 45. By the stated rule, the build takes about 10 minutes, so the spare is 45 - 10 - 24.9 = 10.1 minutes for `million-writes` and 45 - 10 - 26.3 = 8.7 minutes for `million-writes-loads`. Both are at least 8. The run of 2026-12-02 had a cold cache and its steps took 2,460 s and 2,217 s, 1,055 s and 919 s more than the tests. On that cache the two jobs would take about 42 and 41 minutes. If CI shows more than about 37 minutes for either job, split it. No timeout was changed.

On the first CI run with the cutoff gone (2026-12-04), `million-writes` took 42 min 55 s and `million-writes-loads` 38 min 06 s, both past the 37-minute line. A runner is slower than this machine:

| Step on a CI runner | Time |
| --- | --- |
| Build | about 6 minutes |
| Loading 1,000,000 rows through the import routes | 892 s and 924 s (each file of 100,000 rows takes 68 s at first and 117 s at the end) |
| `convert_field` | 478 s (2,093 rows/s) |
| `recalc_field` | 454 s (2,202 rows/s) |
| `build_index` | 151 s (6,632 rows/s) |
| `recompute_flags` | 212 s (4,715 rows/s) |
| `import_run` of 100,000 rows | 105 s |
| `purge_expired`, first run | 310 s |

So the two tests are now four, and `million-writes` is one job with a leg for each. Each leg seeds its own rows and runs about ten minutes of jobs:

| Leg | Its jobs |
| --- | --- |
| `convert` | the conversion and the restart |
| `recalc` | the recalculation with the person's updates, and the index build |
| `flags_import` | the flag change and the import |
| `purge` | trashing by hand and the two retention runs |

Each leg should take 27 to 32 minutes of its 45. No timeout was changed. The seed is the larger part of each leg, so a faster import (phase 4) shortens all four.

`million_rows_test` keeps its SQL seed. Its CI job took 43 min 02 s of 45 on 2026-12-03. Loading its million rows through the API takes about 6 minutes longer, so it would not fit.

## What the tests no longer do

| Direct write in phase 2 | Replaced by |
| --- | --- |
| `INSERT` of 1,000,000 rows and their index rows, and `UPDATE index_status` | ten import files, run by the job runner |
| `INSERT` of the second table | one import file |
| `DELETE FROM jobs` | the jobs run |
| `UPDATE dataset_records SET is_ferpa_sensitive = false`, and `recompute_flags` queued by hand | the label floor route, which queues the job |
| `UPDATE dataset_records SET created_at` and a policy saved with `save_retention_policy` | a retention policy of `max_record_age_days: 0` through the admin routes, scoped to a workspace of its own. An app there holds 100,000 imported rows. |
| `UPDATE jobs SET locked_until` | a lock of three seconds that runs out |

Two things are not a person's action. The job `purge_expired` is queued the way the scheduler queues it, because the scheduler queues it once a day and no route does. The worker's connection is cut to stand in for a crash. The tests read the database to check results, to find a row's id, and to count statements.

The retention policy has its own workspace because a maximum age of nought days expires every row in its scope. The 200 records that a person trashed in the million-row app are still in trash after both purge runs. The policy did not reach them.

## Defects and findings

1. **Fixed.** The paging statements of the index build and the flag job read and sorted the whole table for every page.
2. **Remains.** The retention job still ran twice (attempts: 2) in both runs. Its first run is one transaction of 228 s and 235 s, longer than its 60 s lock.
3. **New.** The import slows as the table grows, and an imported row has a random id. See above.
4. **New.** A flag job that fails for good, or is cancelled, leaves its table protected until the next label change queues another. Nothing queues one on its own. Safe, and it needs a person to notice.
5. **Fixed in phase 4.** `content_scan.rs` ordered its pages by the same shadowed column, so the sensitive content scan sorted the table for every page. Its page statement now names the text column `created_at_text` (`SCAN_PAGE`), and a test reads the plan.
6. **Not changed.** The automation check in `service/records.rs` passes `is_ferpa_sensitive: false` to the policy engine. A button press reads the stored flag and the table's state. No guard template covers `run_automation`, so a test through the API cannot show a refusal that turns on the flag.

## The printed tables

### `million_writes_rewrite`, run 2

```
| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Batches of 1 s or more | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| convert_preview of t1 (reads every row, writes none) | 1000000 | 7.0 s | 143726 | 64 | 100.6 ms | 403.2 ms | 0 | 0.00 | 0.00 | 0.00 | 1 |
| convert_field: text to number | 1000000 | 315.0 s | 3175 | 1546 | 100.6 ms | 14120.3 ms | 35 | 0.02 | 2.01 | 2.00 | 24244 |
| recalc_field: formula rewritten | 1000000 | 298.9 s | 3346 | 995 | 101.0 ms | 7559.0 ms | 56 | 0.02 | 2.02 | 1.00 | 20050 |
| build_index: one field, every row | 1000000 | 90.9 s | 11003 | 500 | 201.5 ms | 508.4 ms | 0 | 0.01 | 2.00 | 1.00 | 8425 |
| convert_preview of t2 (reads every row, writes none) | 20000 | 0.4 s | 55885 | 3 | 101.2 ms | 101.2 ms | 0 | 0.01 | 0.00 | 0.00 | 2 |
| convert_field of the second table, after a restart (the lock ran out first, 3 s at most) | 14500 | 2.0 s | 7102 | 20 | 100.7 ms | 101.0 ms | 0 | 0.02 | 2.01 | 2.00 | 9910 |
```

The restart test killed the worker with 5,500 of 20,000 rows converted. The lock ran out on its own, and a new runner finished the job on its second attempt. History holds 20,000 entries for 20,000 rows. The whole test took 1,488 s.

### `million_writes_loads`, run 2

```
| Operation | Rows | Total | Rows/s | Batches | Median batch | Slowest batch | Batches of 1 s or more | Transactions/row | Scans/row | Rows written/row | WAL bytes/row |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| recompute_flags: raise the flag on every row | 1000000 | 166.9 s | 5993 | 500 | 202.8 ms | 4650.9 ms | 3 | 0.02 | 1.99 | 1.00 | 7414 |
| import_run: 100,000 rows from a file | 100000 | 84.2 s | 1188 | 100 | 707.6 ms | 2825.9 ms | 30 | 0.02 | 11.02 | 7.00 | 83108 |
| purge_expired, first run: ages 100,000 rows into trash, in one transaction | 100000 | 235.4 s | 425 | 0 | n/a | n/a | 0 | 0.05 | 13.02 | 7.00 | 12219 |
| purge_expired, second run: destroys 100,000 trashed rows | 100000 | 12.0 s | 8354 | 87 | 106.3 ms | 318.9 ms | 0 | 0.01 | 9.01 | 6.00 | 6156 |
```

The DELETE route trashed 200 records in 3.1 s (median 14.6 ms, p95 20.2 ms). The whole test took 1,572 s.

## Phase 4: the limits

Measured on 2026-12-04 on the workstation (four cores, Postgres 16 on port 5433, default settings), release build. **The runs of the four legs at 1,000,000 rows were not completed.** A 1,000,000-row test database is 7.2 GB, and the disk of this session had 8.3 GB free, so the first leg filled it at the end of the load and was stopped on purpose. The numbers below are at 500,000 rows, and one load of 1,000,000 rows. A run at 1,000,000 rows on a machine with 20 GB free is still to be done.

### What was slow, and what changed

| Cause | Evidence | Fix |
| --- | --- | --- |
| Imported record ids were random (`rec_` and 16 hex digits of a v4 UUID) | Inserts and id-ordered walks touched random pages of the table and of its primary key. Loading 1,000,000 rows took 567 to 630 s, 34 to 41 s a file of 100,000 and flat, and 35 convert batches took a second or more | `scaffoldry_data::records::new_record_id()`: `rec_`, 12 hex digits of the unix milliseconds, 20 hex digits (80 bits) of randomness. 36 characters. Time-ordered, so inserts and walks have locality. Unique across the system by the primary key, and not guessable (80 random bits). The time is not a secret, since `created_at` shows it. |
| The writer guard compared every old row to its new row before it asked whether any connection names the app | At 500,000 rows the guard's statement took 40 s of the 103 s the update statements took. (In a database of one app, on its own, the guard cost 1% of an update of 20,000 rows. The cost showed in the job, not in isolation.) | Migration 0128: the guard asks first whether any app in the statement has a connection, and returns if none has. Same rule, same error `P0409`, same `scaffoldry.sync_writer` bypass. `bulk_writes_phase4_test` shows it still refuses insert, update, trash and delete on a connected dataset, refuses a statement that touches a connected app and an unconnected one, and allows the sync. |
| One backend does the work of a page, and the GIN index and four btrees take three quarters of it | One stream in the database alone: 6,700 rows a second. Two streams: 13,000. Three: 15% more, and pages of 1.4 to 2.4 s | `convert_field` and `recalc_field` walk the table in two id ranges at once (`calc_jobs.rs`, `walk`). Checkpoints name each range. A checkpoint from before this change resumes as one range. |
| The retention job's first run was one transaction of 235 to 310 s against a lock of 60 s | The job ran twice | The aging runs in pages of 100 rows, each its own transaction, and each page renews the lock. `million_writes_purge` asserts the job ran once, in both runs. |

### Numbers

500,000 rows, one run of each (scratch copy of `million_writes`). The first row of each pair is before phase 4, from the 1,000,000-row phase 3 run, and is not the same size.

| Operation | Phase 3 (1,000,000 rows) | Phase 4 (500,000 rows) | Slowest batch | Person p95 during |
| --- | --- | --- | --- | --- |
| `recalc_field`, one range, new ids and guard | 3,346 rows/s | 5,301 rows/s | 1,634 ms | 129.8 ms |
| `recalc_field`, two ranges, new ids and guard | | 9,588 rows/s | 918 ms | 77.7 ms |
| `recalc_field`, two ranges, each worker rests half a page's time (the code as committed) | | 6,593 rows/s | 2,342 ms | 53.9 ms |
| `build_index` | 11,003 rows/s | 18,067 rows/s | 604 ms | |
| `convert_field`, new ids only (1,000,000 rows) | 3,175 rows/s, slowest 14 s | 4,376 rows/s, slowest 2.4 s | 2.4 s | |
| Import, one file of 100,000 rows, into 0 to 900,000 rows | 84 s | 36 to 39 s | | |
| `purge_expired` aging, 30,000 rows | 235 s for 100,000 | 62 s for 30,000, in 300 pages | 504 ms | |
| `purge_expired` destroy, 30,000 rows | 12 s for 100,000 | 2.6 s | 85 ms | |

A person's PATCH, alone: median 22 to 28 ms, p95 30 to 40 ms. Of that, the statement is 3 ms. The rest is the server's own work (authorization, the manifest, validation of the fields).

### Where the limits stand

| Limit | Result on the workstation | Holds? |
| --- | --- | --- |
| Convert, recalc, index build, re-tag of 1,000,000 rows under 5 minutes and 3,500 rows a second | Recalc 6,593 to 9,588 and build_index 18,067 at 500,000. Convert 4,376 at 1,000,000 (before the guard and walker changes). At 1,000,000 not measured with the final code. | Probably. Not shown. |
| Import of 100,000 rows under 1 minute | 36 to 39 s here. A CI runner is about 1.25 times slower: 45 to 49 s. | Yes, without 2x headroom |
| One batch transaction under 1 s | Purge 0.5 s, build_index 0.6 s, recalc 0.9 to 2.3 s | Not shown. Recalc has a slow batch in two of three runs |
| A person's PATCH during a bulk job: p95 at most 50 ms | 53.9 ms with the rest, 77.7 ms without. Alone: 30 to 40 ms. | **No** |
| Retention job runs once | One attempt in both runs | Yes |

The person's p95 is limited by the cost of one PATCH alone (p95 30 to 40 ms here, and a CI runner is slower). To hold 50 ms during a job on CI, the PATCH itself must get cheaper: its authorization and manifest work are the next place to look.

## Phase 4: the tail, at 1,000,000 rows on CI and at 300,000 rows here

### What CI showed

The four legs at 1,000,000 rows passed on throughput and totals. They failed on the tail.

| Operation | Time | Rows/s | Slowest batch | Batches of 1 s or more |
| --- | --- | --- | --- | --- |
| `convert_field` | 233 s | 4,285 | 2,190 ms (1,677 ms on the restarted table) | 14 |
| `recalc_field` | 138 s | 7,230 | 2,510 ms | 6 |
| `recompute_flags` | 252 s | 3,971 | 1,929 ms | 22 |
| `import_run`, 100,000 rows | 50.9 s | | 1,108 ms | |
| `build_index` | | | 806 ms | 0 |

A person's PATCH alone: median 15.7 ms, p95 17.1 ms. During `recalc_field`: median 23.4 ms, p95 252.9 ms, slowest 825 ms. The limit is p95 at most 50 ms. The purge legs passed. CI runners differ by about 1.6 times between legs.

The earlier reading, "the PATCH must get cheaper" (also written in the phase 4 section above), was wrong. The PATCH alone is 17 ms at p95 on CI.

### Root cause of the slow batches

`dataset_records.search` is a generated `tsvector` with a GIN index. GIN keeps new entries in a pending list, up to `gin_pending_list_limit` (4 MB, about 5,500 of these rows). The write that crosses the limit empties the whole list inside its own transaction. That write is one batch of a bulk job, so that batch takes the cost of the flush: about 370 ms at 300,000 rows, and more as the index grows.

Evidence, at 300,000 rows:
- Page times were two groups, not a spread. A batch was either quick or 500 ms or more.
- 51 of 51 slow pages overlapped a moment when the pending list shrank. No quick page did.
- The database logged no row-lock wait of 50 ms or more. The job's pages were not waiting on locks.
- With the job emptying the list itself every 4,000 rows (outside any page transaction), 0 of 300 pages reached 400 ms. Before, 47 did. Throughput was 6,871 rows/s against 6,790.
- A test sets the index option `gin_pending_list_limit=1000000` so the database never empties the list on its own. Then only the job can have emptied it, and the test shows it did.

### Root cause of the PATCH tail

The slow PATCHes were waiting in `COMMIT` for the WAL to reach disk (`IO:WALSync`, `LWLock:WALWrite`). They line up with checkpoint sync phases. A job writes 8.6 to 12 KB of WAL per row, against `max_wal_size` of 1 GB, so checkpoints come every 9 to 15 s and the log says "checkpoints are occurring too frequently". The largest tails before the fix (290 to 601 ms) also lined up with the in-transaction GIN flush, which holds the WAL writer.

Ruled out:
- Row-lock waits (none of 50 ms or more).
- CPU (the runner had idle cores).
- The cost of the PATCH (17 ms alone on CI).

### What changed

- `pace.rs`: `Pace` sizes a batch by time. The target is 250 ms. It only ever shrinks from the size the job began with, by at most half a step, and comes back a quarter at a time. A short last page says nothing about speed and is ignored.
- `pace.rs`: `SearchList` counts rows written and, every 4,000 rows, the job calls `gin_clean_pending_list` between two pages. An error there is ignored, since the database would have emptied the list itself.
- Used by `walk` (convert and recalc), `recompute_flags`, import and `build_index`. `build_index` takes `Pace` only.
- The purge test printed "0 batches" for the first run because it counted progress moves, and that job reports by page. The job's own count was right. The test now prints the job's count and asserts it equals the number of pages.

No limit was changed. Authorization, the writer guard and row locking are untouched.

### Before and after, 300,000 rows, one runner

| Operation | Before: slowest batch | After: slowest batch | Before: rows/s | After: rows/s | Batches of 1 s or more (both) |
| --- | --- | --- | --- | --- | --- |
| `convert_field` | 936 ms | 380 ms | 5,130 | 5,450 | 0 |
| `recalc_field` | 693 ms | 412 ms | 5,909 | 5,728 | 0 |
| `recompute_flags` | 805 ms | 613 ms | 7,781 | 7,495 | 0 |
| `build_index` | 807 ms | 606 ms | 17,872 | 18,113 | 0 |
| `import_run`, 100,000 rows | 706 ms | 606 ms | 2,876 | 2,572 | 0 |
| `purge_expired`, first run | 577 ms | 596 ms | 470 | 463 | |

The limit is 3,500 rows/s for the walks. Divided by 1.6 for a slower runner, convert here gives 3,400 and recalc 3,580, so convert has no headroom on paper. CI's own convert run, before the change, was 4,285 rows/s. Import has its own limit, 100,000 rows in a minute: 11.7 s here, 50.9 s on CI before the change. Import was 2,876 rows/s before and 2,572 after in these single runs, and that difference is within the 1.6 times spread between runners.

### What this does not show

- **The 300,000-row run on this runner did not reproduce CI's batches of 1 s or more.** The before run had none. The root cause rests on the controlled runs above (slow pages and list drains overlap, and a job that empties the list removes them), not on a reproduction of CI's numbers.
- **The person's p95 during a job is not shown to be under 50 ms.** Over about 240 samples it was 43 to 45 ms after the change, and the largest PATCH fell from 290 to 601 ms to 85 to 246 ms. In the one million-test run with 39 samples it was 73.8 ms after (a `LIMIT FAILED`) and 39.8 ms before. A p95 over 39 samples is one or two requests. Checkpoint timing sets this tail, and it is not under the job's control.
- The explicit flush adds about 35 to 45% WAL per row. Throughput did not drop in the A/B runs.
- No run at 1,000,000 rows was possible here (7.2 GB database, 8 GB free). The CI run of this commit is the test.

Options not taken: asynchronous commit for the person's PATCH (a durability change for little gain), and a larger `max_wal_size` on the CI database or in deployment (an environment decision; it removes the frequent checkpoints, and is the next thing to try if the p95 limit fails on CI).

### The database settings (approved 2026-12-06)

The CI run of the change above still failed two limits. Recalc's slowest batch was 1,279.5 ms and a person's p95 during it was 250.3 ms. Recompute_flags had 34 batches of 1 s or more. A batch sized to take 250 ms that takes 1.7 s is waiting, not working. The CI database ran with the stock settings: 128 MB of cache and a checkpoint after every 1 GB of log.

`deploy/docker-compose.yml` now starts PostgreSQL with these settings. CI and deployments both use that file, so the test measures what ships.

| Setting | Stock | Now | Why |
|---|---|---|---|
| `shared_buffers` | 128 MB | 2 GB, set by `POSTGRES_SHARED_BUFFERS` | Cache for a 7 GB table. Set it to about a quarter of the machine's memory. |
| `max_wal_size` | 1 GB | 8 GB | A checkpoint every 9 to 15 s during a bulk job becomes one every minute or more. |
| `checkpoint_completion_target` | 0.9 | 0.9 | Already the default since PostgreSQL 14. It is set so the choice is visible. |
| `wal_compression` | off | lz4 | pglz (`on`) was tried and removed. lz4 went in after: see "Compressing the log with lz4". |
| `shm_size` (container) | 64 MB | 1 GB | Room for parallel queries' shared memory. |

The cost is more memory, up to 8 GB more disk for the log, and a longer recovery after a crash.

With `wal_compression` on (CI run of 3b6a522), recalc improved: slowest batch 491.8 ms, a person's p95 54.4 ms (250.3 ms before). But every insert-heavy step got slower. Loading a 100,000-row file took 69 to 72 s against 36 to 61 s before. Import took 70.7 s against its limit of 60 s. The first retention run took 457.2 s against 218.9 s, with a slowest batch of 2,252.7 ms. Compressing every full-page image costs CPU on a 4-core runner. The next run keeps the other settings and turns compression off again, so one setting changes at a time.

### CI at 1,000,000 rows after the database settings (head 18b876d)

| Operation | Limit | Result |
|---|---|---|
| `recalc_field`, a person's PATCH p95 during the job | 50 ms | 56.7 ms (28.6 ms alone on this runner). Fails. |
| `recalc_field`, slowest batch | under 1,000 ms | 677 ms. Passes. |
| `convert_field`, slowest batch | under 1,000 ms | 1,137.7 ms. One batch over. |
| `recompute_flags`, slowest batch | under 1,000 ms | 1,532 ms. Four batches over. |
| Import and retention | their limits | Pass. |

An earlier look at the person's PATCH showed it waiting in `COMMIT` for the log to reach the disk (`IO:WALSync`, `LWLock:WALWrite`). A job's batch commits and waits for the same disk flush, and the two queue together.

### Bulk batches commit without waiting for the disk

A batch of a bulk job runs `SET LOCAL synchronous_commit = off` (`pace::async_commit`, the first statement of its transaction). Its commit returns at once and the database writes the log to the disk a moment later, so the commit does not queue in front of a person's commit. The job's own saves (progress, checkpoint, lock renewal in `JobCtx`, and an import's checkpoint) do the same, each in its own short transaction. If they waited for the disk, they would carry the batch's wait with them, because one flush covers everything written before it.

A person's own write is not changed. It keeps the default and waits for the disk. So does the end of a job (`done`, `failed`, `cancelled`) and its result. `SET LOCAL` ends with the transaction, so the shared connection pool is not affected.

**Why it is safe.** The database writes its log in order, and after a crash it replays a prefix of it. A job saves its checkpoint after its batch has committed. So a checkpoint that is on the disk means its batch is on the disk, and a batch that is lost takes every later checkpoint with it. The job resumes from the last checkpoint it has and does the lost batches again. The batches are written to be repeated: a row that is already right is left as it is. The purge batches carry their marker in the same transaction (the row's trash mark, or the `done` flag of the notes), which is the same guarantee in a simpler form.

**What is lost in a crash.** The last fraction of a second of a job's work (up to about 0.6 s of log, three times `wal_writer_delay`). The database is not damaged, and no person's write is lost.

**Where it is on.** `convert_field` (both paths), `recalc_field` (the walk and the owners walk), `build_index`, `recompute_flags` (pages and trash pages), `import_run` and the two retention batches (aging into trash, destroying).

**Tests.** A trigger records the setting each write ran under. A recalc, a convert and an import are checked: their record writes, checkpoints and progress ran with `off`, and the job's completion ran with `on` (`calc_recalc_test.rs`, `import_phase1_test.rs`). A person's PATCH through the API ran with `on`. The retention batches have their own test in `retention_test.rs`. `build_index` and `recompute_flags` have the same code and no probe test yet.

**Retention report.** The retention result had no count of batches of 1 s or more, so the million test printed "0 batches of 1 s or more" beside a slowest batch of 2,252.7 ms. The run now counts them (`purge::Timing`), and a test checks the count.

**Result.** Not yet measured on CI at 1,000,000 rows. That run is the test of whether the person's PATCH p95 falls under 50 ms and the slow batches go.

### What CI showed with the batches committing early (head 2e6a73e, then 088f1bc)

The runs at 2e6a73e and 088f1bc printed the waits of every backend, sampled every 10 ms (`tests/common/waits.rs`). They change nothing and are not a limit.

| Operation | Limit | 2e6a73e | 088f1bc |
|---|---|---|---|
| `recalc_field`, slowest batch | under 1,000 ms | 4,304.7 ms | 393.8 ms. Passes. |
| `recalc_field`, a person's PATCH p95 during the job | 50 ms | 163.9 ms | 79.9 ms (16.3 ms median alone, 26.1 ms during). Fails. |
| `recompute_flags`, slowest batch | under 1,000 ms | 1,623.5 ms | 1,108.6 ms (3 batches of 1 s or more). Fails. |
| `convert_field`, slowest batch after a restart | under 1,000 ms | 1,033.7 ms | 1,140.2 ms (1 batch). Fails. The main conversion's slowest was 963.8 ms. |
| `import_run`, 100,000 rows | under 60 s | 52.0 s | 71.1 s. Fails. |

At 2e6a73e the runner's disk was slow: recalc's long batches waited on reading the table (`IO:DataFileRead`). The flag job's long batches came from the sensitive content scan's page statement, which sorted the table for every page (finding 5, now fixed).

At 088f1bc, the flag job's three long batches waited on reading the table from disk (`IO:DataFileRead`) and on the search index's list (`Lock:page`). The import ran on a runner where every 100,000-row seed file, loaded through the same route, took 65 to 72 s. On the recalc leg's runner they took 41 to 51 s. The restart conversion had no wait diagnostics; the convert leg prints them from the next run on.

At 088f1bc, 11 of 112 PATCHes took over 50 ms. In each, a backend waited on the log for most of the PATCH: 4 to 14 samples of `LWLock:WALWrite` or `IO:WalSync`. The job's batches commit without waiting, so the backend waiting is most likely the person's own commit. The sampler counts a backend as the person's only when it sees the person's `UPDATE`, so a commit wait falls on the job's side of the table. A person's commit waits until the disk has the log up to its own entry, and the job's log is ahead of it. Several slow PATCHes also fell while a checkpoint was writing, when each page a job first changes goes into the log whole.

### Compressing the log with lz4

Less log means less for a person's commit to wait on. A test on a 200,000-row table with the same shape (32 fields in `jsonb`, five indexes on fields, a GIN index on `search`) updated every row in batches of 1,000 after a checkpoint. Each pair ran off, then lz4, on PostgreSQL 16 in the development container.

| Run | Log per row, off | Log per row, lz4 | Less | Time, off | Time, lz4 |
|---|---|---|---|---|---|
| 1 | 6,674 B | 5,009 B | 25% | 12.3 s | 13.5 s |
| 2 | 7,224 B | 5,498 B | 24% | 13.7 s | 14.8 s |
| 3 | 7,962 B | 5,940 B | 25% | 14.8 s | 16.9 s |

The table grew between runs, so the sizes rise. Each pair is comparable. pglz, the compressor that `on` chooses, took 18.0 s against 10.3 s for lz4 in an earlier pair. That matches the slower inserts it caused on CI. `deploy/docker-compose.yml` now sets `wal_compression=lz4`. The official PostgreSQL images are built with lz4.

**Result on CI (head aa564f3).** The log of recalc fell from 6,179 to 4,738 bytes a row, as measured. A person's PATCH p95 during recalc rose to 110.3 ms (79.9 ms before), on a runner that was slower with no job running too (median 21.0 ms against 16.3 ms). In two slow PATCHes the sampler caught the person's backend, and it waited on `LWLock:WALWrite` and `IO:WalSync` both times. The wait is the disk's flush time, not the amount of log. lz4 stays: it cuts the log at little cost.

| Operation | Limit | aa564f3 |
|---|---|---|
| `recalc_field`, slowest batch | under 1,000 ms | 578.5 ms. Passes. |
| `recalc_field`, a person's PATCH p95 | 50 ms | 110.3 ms. Fails. |
| `recompute_flags`, slowest batch | under 1,000 ms | 1,412.0 ms (3 batches). Fails. The longest page waited on reading the table (103 of 129 samples). |
| `import_run`, 100,000 rows | under 60 s | 70.9 s. Fails. Each seed file took 66 to 72 s on this runner. |
| `convert_field` after a restart, slowest batch | under 1,000 ms | 1,056.7 ms. Fails. It is the first page: 1,049 ms, against 60 to 80 ms for the pages after it. |
| `purge_expired`, first run, slowest batch | under 1,000 ms | 1,114.5 ms (1 batch). Fails. Each seed file took 67 to 78 s on this runner, the slowest yet. Aging took 560.2 s. |

### A job's first batch is a quarter of its size

The first page of the conversion resumed after a restart took over a second in three runs in a row: 1,033.7, 1,140.2 and 1,056.7 ms. The pages after it took 60 to 80 ms. The diagnostics at aa564f3 show that page half on the CPU and half reading and writing data pages: the cache was cold, and the job's first page has no time to be sized by. `Pace` now begins at a quarter of the size the job was given and grows by a quarter after each quick batch. A job of 500 rows to a batch takes 125, 156, 195, 243, 303, 378 and 472 rows before its full size, seven batches. The import, the walks of recalc and convert, the index build and the flag job all start this way. The retention job's batches are a fixed 100 rows and are not changed.

**Result on CI (head b46a998).** Flags, import and retention passed. Recalc's person p95 and convert's restart did not.

| Operation | Limit | b46a998 |
|---|---|---|
| `recalc_field`, slowest batch | under 1,000 ms | 835.6 ms. Passes. |
| `recalc_field`, a person's PATCH p95 | 50 ms | 92.3 ms, slowest 719.8 ms. Fails. |
| `build_index`, slowest batch | under 1,000 ms | 1,207.8 ms (1). Fails, the first time. Measured between two moves of the progress. |
| `recompute_flags`, slowest batch | under 1,000 ms | 804.7 ms. Passes. |
| `import_run`, 100,000 rows | under 60 s | 51.0 s. Passes. |
| `convert_field`, slowest batch | under 1,000 ms | 876.1 ms. Passes. |
| `convert_field` after a restart, slowest batch | under 1,000 ms | 1,088.6 ms. Fails. The first page again: 1,087 ms, 71 of 108 samples on the CPU. |
| `purge_expired`, first run, slowest batch | under 1,000 ms | 723.7 ms. Passes. |

The slow start did not change the restart's first page, which now held about 125 rows. So the cost was not in the rows.

### A walk starts right before the first row of its table

A walk reads each page in the order of the ids: `id > after AND id <= to ORDER BY id`, filtered by app and table. No index starts with the table and then the id, so the primary key is read in order and each row is checked. A range with no start, which is the first range of every walk, began at the very first id. Ids are made in time order, and the second table's rows were made after the first table's million. So the first page of the second table read and checked a million rows before it found its own, inside its transaction and holding its locks. That is the 71 samples on the CPU. The walk of the first table never paid it, because its ids come first.

The walk now asks for the largest id before the table's first row (`records::id_before_table` in the data crate) and starts there. It asks once, before any page, and holds no lock. The read it does is the same read the first page did, now outside the page. A range resumed after a restart that had not started is started the same way. The end of the last range is not bounded, so a row added during the job is still reached. A test makes rows of another app whose ids come before and after a table's, and checks the start (`calc_recalc_test.rs`).

### The index build reports the time of each page

The index build's batches were timed by the test from two moves of the job's progress. That time also holds the job's own saves (the lock, the progress and the checkpoint), which are not a page. The walks already report the time of each page's transaction, from its first statement to its commit, and the test reads that. The index build now does the same: its result carries `batches`, `slowest_batch_ms` and `batches_over_one_second`. The million test prints the old measure beside it, so both are on the record. The recalc leg prints the index build's waits too.

**Result on CI (head 13a9f02).** The walk's start fixed the restart.

| Operation | Limit | b46a998 | 13a9f02 |
|---|---|---|---|
| `convert_field`, 1,000,000 rows | under 300 s | 226.9 s | 142.9 s, 6,996 rows/s. Slowest batch 522.7 ms. Passes. |
| `convert_field` after a restart, slowest batch | under 1,000 ms | 1,088.6 ms | 38.2 ms. The whole run took 0.9 s, from 3.5 s. Passes. |
| `build_index`, slowest page | under 1,000 ms | 1,207.8 ms (between two moves of the progress) | 631.7 ms. The slowest time between two moves of the progress was 603.7 ms. Passes. |
| `recalc_field`, slowest batch | under 1,000 ms | 835.6 ms | 811.8 ms. Passes. |
| `purge_expired`, first run, slowest batch | under 1,000 ms | 723.7 ms | 899.1 ms. Passes. |
| `recompute_flags`, slowest batch | under 1,000 ms | 804.7 ms | 1,309.5 ms between two moves of the progress. Fails. See below. |
| `import_run`, 100,000 rows | under 60 s | 51.0 s | 60.3 s. Fails. Each seed file took 52 to 60 s on this runner. |
| `recalc_field`, a person's PATCH p95 | 50 ms | 92.3 ms | 121.4 ms. Fails. |

The first table's conversion was faster too. Its second range began with no start as well, but its ids come first, so the cost was smaller. The rest of the time saved is the runner.

### The flag job reports the time of each page

The flag job's slowest "batch" at 13a9f02 was 1,309.5 ms, measured between two moves of its progress. None of its page transactions was a second long. The longest transaction, 1,178 ms, was the emptying of the search list, waiting on `Lock:page` while the database emptied the same list. That runs between two pages and holds no lock of a row. The flag job now reports the time of each page's transaction, its pages of the trash included, as the walks and the index build do (`pace::Batches`). The million test prints the time between two moves of the progress beside it.

**Result on CI (head 238d63c).** Every limit holds but one: a person's PATCH p95 during recalc, 53.8 ms against 50 ms.

| Operation | Limit | 238d63c |
|---|---|---|
| `convert_field`, 1,000,000 rows | under 300 s, 3,500 rows/s | 208.7 s, 4,791 rows/s. Slowest batch 595.6 ms. Passes. |
| `convert_field` after a restart, slowest batch | under 1,000 ms | 54.4 ms. Passes. |
| `recalc_field`, 1,000,000 rows | under 300 s, 3,500 rows/s | 143.4 s, 6,975 rows/s. Slowest batch 384.9 ms. Passes. |
| `build_index`, 1,000,000 rows | under 300 s, 3,500 rows/s | 70.7 s, 14,137 rows/s. Slowest page 512.9 ms. Passes. |
| `recompute_flags`, 1,000,000 rows | under 300 s, 3,500 rows/s | 118.4 s, 8,447 rows/s. Slowest page 591.0 ms; slowest time between two moves of the progress 804.3 ms. Passes. |
| `import_run`, 100,000 rows | under 60 s | 54.4 s. Passes. |
| `purge_expired`, first run, slowest batch | under 1,000 ms | 993.7 ms. Passes, with little room. |
| `purge_expired`, second run, slowest batch | under 1,000 ms | 201.4 ms. Passes. |
| `recalc_field`, a person's PATCH p95 | 50 ms | 53.8 ms (16.4 ms alone). Fails. |

Over the last five runs a person's PATCH p95 during recalc was 79.9, 110.3, 92.3, 121.4 and 53.8 ms. It followed the runner: the median with no job running was 16.3, 21.0, 19.4, 21.6 and 16.4 ms. Where the sampler caught the person's own backend during a slow PATCH, it waited for the log to reach the disk. What is left is the runner's disk or the durability of a person's save, and both are the owner's decision.


### The retention job sizes its pages by time

At bdb6e14 the retention job's first run failed its limit: its slowest batch was 1,108.0 ms. Over five CI runs that batch was 1,114, 724, 899, 994 and 1,108 ms. A page that ages records into trash was a fixed 100 rows. Each row is a full trash write, about 3.8 ms on CI, so a page was about 380 ms and its tail went over a second.

The query that finds a page is not the cost. Here it took 1 to 2 ms with 300,000 other rows in the table.

The pages are now sized by time with `Pace`, as every other bulk job is. A page holds at most 100 rows, starts at 25 and aims at a quarter of a second. A test makes each row take 10 ms. Fixed pages of 100 were 3 batches, 2 of them over a second, the slowest 1,314 ms. Paced pages are 8 or more, each under 600 ms.
