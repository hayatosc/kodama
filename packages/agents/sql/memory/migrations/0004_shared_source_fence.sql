-- This table stays empty: a changed source rolls back the entire shared write batch.
CREATE TABLE shared_source_fence (
  eligible INTEGER NOT NULL CONSTRAINT shared_source_changed CHECK (eligible = 1)
);
