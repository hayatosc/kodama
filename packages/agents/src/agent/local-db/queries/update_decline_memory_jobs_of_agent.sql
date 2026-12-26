UPDATE kodama_memory_jobs
SET status = 'settled', outcome = 'declined', settled_at = :settledAt
WHERE status = 'queued'
  AND (
    (
      json_extract(payload_json, '$.sourceKind') IS NULL
      AND json_extract(payload_json, '$.sourceAgentId') = :agentId::text
    )
    OR json_extract(payload_json, '$.scope') = :scope::text
  )
RETURNING job_id AS jobId;
