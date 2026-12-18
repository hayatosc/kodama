SELECT id, revision, kind, content, source_entry_from AS firstEntry, source_entry_to AS lastEntry
FROM memory_records
WHERE scope = :scope AND source_agent_id = :agentId AND status = 'active'
  AND source_entry_from <= :throughEntry AND source_entry_to > :afterEntry
ORDER BY source_entry_from DESC, id
LIMIT 10;
