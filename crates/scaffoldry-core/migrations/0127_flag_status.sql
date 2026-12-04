-- Bulk writes phase 3: a label change no longer rewrites every row's stored flag inside the request. It queues the job
-- `recompute_flags`, and this table says whether that job has caught up.
--
-- A change to a label, a floor, a tag or a protected category raises `wanted` by one, in the same transaction as the change. The job
-- reads `wanted` before it starts, works through the table, and then sets `done` to the value it read. A table is stale while
-- `wanted > done`. A stale table is treated as protected by every reader of the flag, so a job that fails, is cancelled or is slow
-- leaves the table closed, never open. Job state cannot say this: a failed or cancelled job leaves the queue and the flags stay behind.
--
-- A table with no row has never had a label change since this table was made, and its flags are as the writes left them.
CREATE TABLE IF NOT EXISTS flag_status (
    app_slug VARCHAR(64) NOT NULL,
    table_id VARCHAR(64) NOT NULL,
    wanted BIGINT NOT NULL DEFAULT 0,
    done BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (app_slug, table_id)
);
