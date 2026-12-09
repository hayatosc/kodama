-- This table stays empty: inserting a row rolls back an archive batch whose candidate is no longer stale.
CREATE TABLE skill_curation_fence (
  stale INTEGER NOT NULL CONSTRAINT skill_no_longer_stale CHECK (stale = 1)
);
