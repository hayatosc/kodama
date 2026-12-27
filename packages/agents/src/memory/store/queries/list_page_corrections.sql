SELECT old.content AS oldContent, new.content AS newContent
FROM memory_records AS old
INNER JOIN memory_records AS new ON new.id = old.superseded_by
WHERE new.scope IN (SELECT CAST(value AS TEXT) FROM json_each(:scopesJson))
  AND new.source_agent_id = :sourceId
  AND new.source_kind = 'workspace'
  AND old.source_kind = 'workspace'
  AND new.source_entry_from <= :throughEntry AND new.source_entry_to > :afterEntry
ORDER BY new.source_entry_from DESC, new.id
LIMIT :limit;
