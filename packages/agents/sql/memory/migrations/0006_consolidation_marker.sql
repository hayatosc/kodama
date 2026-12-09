-- Existing rows keep their updated_at position in any unfinished scan window.
ALTER TABLE memory_records ADD COLUMN consolidation_at INTEGER;

CREATE TABLE consolidation_cutoff (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  before_at INTEGER NOT NULL
);

-- A write on the far side of a scan belongs to its successor, even when the clocks disagree.
CREATE VIEW consolidation_write_marker AS
SELECT MAX(
  CAST(unixepoch('subsec') * 1000 AS INTEGER),
  COALESCE((SELECT before_at FROM consolidation_cutoff WHERE id = 1), 0)
) AS at;
