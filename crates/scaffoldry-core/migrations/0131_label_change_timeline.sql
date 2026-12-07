-- Pilot readiness phase 6: the rest of a scheduled label change's timeline.
--
-- `reminded_days` is the step of the last reminder a person on the plan was sent: 7 for the week before, 1 for the day before. Each step is
-- sent once. `applied_notified_at` records the notice on the date. `report_sent_at` records the closing report to the stewards.
ALTER TABLE label_change_audience ADD COLUMN IF NOT EXISTS reminded_days INT;
ALTER TABLE label_change_audience ADD COLUMN IF NOT EXISTS applied_notified_at TIMESTAMPTZ;
ALTER TABLE label_changes ADD COLUMN IF NOT EXISTS report_sent_at TIMESTAMPTZ;
