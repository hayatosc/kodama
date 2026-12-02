DELETE FROM memory_ledger
WHERE seq IN (
  SELECT seq
  FROM memory_ledger
  WHERE target IN ('skill', 'task') AND target_id LIKE :pattern
  LIMIT :limit
);
