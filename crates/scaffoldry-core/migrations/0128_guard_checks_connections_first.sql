-- Bulk writes phase 4: the writer guard asks whether any connection names the app before it compares rows.
--
-- The guard of data layer connections phase 1 runs once for each statement and joins the statement's old rows to its new rows, and
-- both to `connections`. Most apps have no connection, so the join found nothing, but it compared every old row to its new row first.
-- At a million rows that was 45 ms for a page of 1,000 rows, and 39% of the time of the statement that wrote the page (recalc_field
-- measured at 500,000 rows: 40 of 103 seconds of database time).
--
-- The rule is the same: a change to the data or the trash flag of a row of an app that has a connection is refused, unless the sync
-- is the writer. It is now asked in this order: is the sync the writer, does any app the statement touched have a connection, and only
-- then which rows changed. A statement that touches no connected app returns after reading the names of the apps.
CREATE OR REPLACE FUNCTION guard_dataset_insert() RETURNS trigger AS $$
BEGIN
    IF current_setting('scaffoldry.sync_writer', true) = 'on' THEN
        RETURN NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM connections c WHERE c.dataset_app IN (SELECT n.app_slug FROM new_rows n)) THEN
        RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM new_rows n JOIN connections c ON c.dataset_app = n.app_slug) THEN
        RAISE EXCEPTION 'read_only_source: a dataset''s records are changed only by its sync' USING ERRCODE = 'P0409';
    END IF;
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION guard_dataset_update() RETURNS trigger AS $$
BEGIN
    IF current_setting('scaffoldry.sync_writer', true) = 'on' THEN
        RETURN NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM connections c WHERE c.dataset_app IN (SELECT n.app_slug FROM new_rows n)) THEN
        RETURN NULL;
    END IF;
    IF EXISTS (
        SELECT 1 FROM old_rows o JOIN new_rows n ON n.id = o.id JOIN connections c ON c.dataset_app = n.app_slug
        WHERE n.data IS DISTINCT FROM o.data OR n.deleted_at IS DISTINCT FROM o.deleted_at
    ) THEN
        RAISE EXCEPTION 'read_only_source: a dataset''s records are changed only by its sync' USING ERRCODE = 'P0409';
    END IF;
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION guard_dataset_delete() RETURNS trigger AS $$
BEGIN
    IF current_setting('scaffoldry.sync_writer', true) = 'on' THEN
        RETURN NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM connections c WHERE c.dataset_app IN (SELECT o.app_slug FROM old_rows o)) THEN
        RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM old_rows o JOIN connections c ON c.dataset_app = o.app_slug WHERE o.deleted_at IS NULL) THEN
        RAISE EXCEPTION 'read_only_source: a dataset''s records are changed only by its sync' USING ERRCODE = 'P0409';
    END IF;
    RETURN NULL;
END
$$ LANGUAGE plpgsql;
