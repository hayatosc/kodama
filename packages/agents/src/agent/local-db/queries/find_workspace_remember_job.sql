SELECT job_id AS jobId
FROM kodama_memory_jobs
WHERE kind = 'remember'
  AND json_extract(payload_json, '$.sourceWorkspaceId') = :workspaceId::text
  AND json_extract(payload_json, '$.sourceAgentId') = :agentId::text
  AND json_extract(payload_json, '$.sourceEntries.to') = :seq::integer
  AND (outcome IS NULL OR outcome IN ('persisted', 'declined'))
LIMIT 1;
