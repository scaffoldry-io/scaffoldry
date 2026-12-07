-- Pilot readiness phase 6: every row a review finding matched, by id. The finding shows five of them; confirming it proposes all.
-- An id is not a value, so the rule of content_findings holds: no matched value is kept beside the rows.
CREATE TABLE IF NOT EXISTS content_finding_rows (
    finding_id UUID NOT NULL REFERENCES content_findings(id) ON DELETE CASCADE,
    record_id TEXT NOT NULL,
    PRIMARY KEY (finding_id, record_id)
);
