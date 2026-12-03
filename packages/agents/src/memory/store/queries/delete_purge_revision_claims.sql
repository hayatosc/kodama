DELETE FROM revision_claims
WHERE (target, target_id, revision) IN (
  SELECT target, target_id, revision FROM (
    SELECT c.target, c.target_id, c.revision
    FROM memory_records AS r
    JOIN revision_claims AS c ON c.target = 'record' AND c.target_id = r.id
    WHERE r.scope = :scope
    UNION ALL
    SELECT target, target_id, revision
    FROM revision_claims
    WHERE (target = 'checkpoint' AND target_id = :agentId)
      OR (target IN ('skill', 'task') AND target_id LIKE :pattern)
  )
  LIMIT :limit
);
