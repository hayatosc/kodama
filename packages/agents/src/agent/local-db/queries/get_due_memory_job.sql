WITH due AS (
  SELECT
    job_id AS jobId,
    kind,
    priority,
    payload_json AS payloadJson,
    status,
    outcome,
    attempts,
    not_before AS notBefore,
    started_at AS startedAt,
    created_at AS createdAt,
    settled_at AS settledAt,
    CASE
      WHEN kind = 'extract' THEN ROW_NUMBER() OVER (
        PARTITION BY
          CASE WHEN kind = 'extract' THEN COALESCE(json_extract(payload_json, '$.sourceKind'), 'agent') END,
          CASE WHEN kind = 'extract' THEN COALESCE(
            json_extract(payload_json, '$.sourceWorkspaceId'),
            json_extract(payload_json, '$.sourceAgentId')
          ) END
        ORDER BY
          json_extract(payload_json, '$.afterEntry') ASC,
          created_at ASC,
          job_id ASC
      )
      ELSE 1
    END AS sourceRank
  FROM kodama_memory_jobs
  WHERE status = 'queued' AND not_before <= :now
)
SELECT
  jobId,
  kind,
  priority,
  payloadJson,
  status,
  outcome,
  attempts,
  notBefore,
  startedAt,
  createdAt,
  settledAt
FROM due
WHERE sourceRank = 1
ORDER BY priority ASC, createdAt ASC, jobId ASC
LIMIT 1;
