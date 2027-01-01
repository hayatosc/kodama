SELECT
  id,
  task_id AS taskId,
  nominal_at AS nominalAt,
  coalesced_from AS coalescedFrom,
  state,
  submission_id AS submissionId,
  admission_started AS admissionStarted,
  retry_at AS retryAt,
  attempts,
  outcome,
  settled_at AS settledAt
FROM kodama_scheduled_occurrences
WHERE id IN (
  SELECT (
    SELECT o.id
    FROM kodama_scheduled_occurrences AS o
    WHERE o.task_id = CAST(requested.value AS TEXT)
    ORDER BY o.nominal_at DESC
    LIMIT 1
  )
  FROM json_each(:idsJson::text) AS requested
);
