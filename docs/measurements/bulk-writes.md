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
