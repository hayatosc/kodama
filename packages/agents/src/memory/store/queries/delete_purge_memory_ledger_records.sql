DELETE FROM memory_ledger
WHERE target = 'record' AND target_id IN (
  SELECT id FROM memory_records WHERE scope = :scope ORDER BY id LIMIT :limit
);
