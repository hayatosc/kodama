-- A changed revision loses a curation claim; only a same-revision refresh is a benign skip.
ALTER TABLE skill_curation_fence ADD COLUMN revision_matches INTEGER NOT NULL DEFAULT 1
  CONSTRAINT skill_revision_changed CHECK (revision_matches = 1);
