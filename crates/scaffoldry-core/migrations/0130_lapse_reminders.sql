-- Pilot readiness phase 6: reminders before access lapses.
--
-- `reminded_at` on a system grant is set by the job that tells the owner its review date is near, in the statement that finds it, so the
-- owner is told once. A new grant is a new row, so a renewed grant is reminded again.
ALTER TABLE system_grants ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ;

-- A condition on a person's record is a date. One row here for each notice sent about one date: `before` it lapses, and once it has
-- `lapsed`. A new date is a new row, so a renewed condition is reminded again. The row is inserted before the notice is sent and removed
-- if the notice fails, so two runs cannot both send it.
CREATE TABLE IF NOT EXISTS condition_notices (
    eppn VARCHAR(255) NOT NULL,
    condition_id VARCHAR(64) NOT NULL,
    until DATE NOT NULL,
    kind VARCHAR(8) NOT NULL CHECK (kind IN ('before', 'lapsed')),
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (eppn, condition_id, until, kind)
);
