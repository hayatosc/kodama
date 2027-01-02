DELETE FROM memory_ledger
WHERE seq IN (
  SELECT seq FROM (
    SELECT l.seq
    FROM memory_records AS r
    JOIN memory_ledger AS l ON l.target = 'record' AND l.target_id = r.id
    WHERE r.scope = :scope
    UNION ALL
    SELECT seq
    FROM memory_ledger
    WHERE target IN ('skill', 'task') AND target_id LIKE :pattern
  )
  LIMIT :limit
);
