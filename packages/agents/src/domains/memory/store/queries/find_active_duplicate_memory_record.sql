SELECT id
FROM memory_records
WHERE status = 'active'
  AND scope = :scope
  AND kind = :kind
  AND content = :content
  AND source_kind = :sourceKind
  AND source_agent_id = :sourceAgentId
  AND IFNULL(source_entry_from, -1) = IFNULL(:sourceEntryFrom::nullable(int), -1)
  AND IFNULL(source_entry_to, -1) = IFNULL(:sourceEntryTo::nullable(int), -1)
LIMIT 1;
