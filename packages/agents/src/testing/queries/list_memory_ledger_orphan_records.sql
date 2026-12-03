SELECT target_id AS targetId
FROM memory_ledger
WHERE target = 'record' AND target_id NOT IN (SELECT id FROM memory_records);
