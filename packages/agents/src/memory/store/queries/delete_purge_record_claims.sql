DELETE FROM revision_claims
WHERE (target, target_id, revision) IN (
  SELECT c.target, c.target_id, c.revision
  FROM memory_records AS r
  JOIN revision_claims AS c ON c.target = 'record' AND c.target_id = r.id
  WHERE r.scope = :scope
  LIMIT :limit
);
