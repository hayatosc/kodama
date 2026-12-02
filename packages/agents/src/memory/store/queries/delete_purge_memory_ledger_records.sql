DELETE FROM memory_ledger
WHERE seq IN (
  SELECT ledger.seq
  FROM memory_ledger AS ledger
  JOIN memory_records AS record ON record.id = ledger.target_id
  WHERE ledger.target = 'record' AND record.scope = :scope
  LIMIT :limit
);
