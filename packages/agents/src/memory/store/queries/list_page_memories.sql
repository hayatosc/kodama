SELECT id, scope, revision, kind, content, origin, source_entry_from AS firstEntry, source_entry_to AS lastEntry
FROM memory_records AS mr
WHERE scope IN (SELECT CAST(value AS TEXT) FROM json_each(:scopesJson))
  AND source_agent_id = :sourceId
  AND source_kind = :sourceKind
  AND status = 'active'
  AND source_entry_from <= :throughEntry AND source_entry_to > :afterEntry
  AND NOT EXISTS (
    SELECT 1 FROM memory_records AS required_target
    WHERE required_target.id = mr.overrides
      AND required_target.status = 'active'
      AND required_target.required = 1
      AND required_target.scope != mr.scope
      AND required_target.scope IN (SELECT CAST(value AS TEXT) FROM json_each(:readableJson))
  )
ORDER BY source_entry_from DESC, id
LIMIT :limit;
