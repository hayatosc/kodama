SELECT
  id,
  scope,
  kind,
  content,
  search_version AS searchVersion,
  status,
  superseded_by AS supersededBy,
  origin,
  source_agent_id AS sourceAgentId,
  source_entry_from AS sourceEntryFrom,
  source_entry_to AS sourceEntryTo,
  run_id AS runId,
  importance,
  pinned,
  overrides,
  required,
  use_count AS useCount,
  last_used_at AS lastUsedAt,
  observed_at AS observedAt,
  created_at AS createdAt,
  updated_at AS updatedAt,
  revision,
  source_kind AS sourceKind,
  source_meta_json AS sourceMetaJson
FROM memory_records
WHERE scope = :scope AND status = 'active'
ORDER BY updated_at DESC, id DESC
LIMIT :limit;
