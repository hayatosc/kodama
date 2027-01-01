INSERT INTO review_run_history (
  repo, pr_number, started_at, updated_at, summary_json, findings_json, metrics_json
) VALUES (:repo, :prNumber, :startedAt, :updatedAt, :summaryJson, :findingsJson, :metricsJson)
ON CONFLICT (repo, pr_number, started_at) DO UPDATE SET
  updated_at = excluded.updated_at,
  summary_json = CASE WHEN excluded.updated_at > review_run_history.updated_at
    OR (json_extract(review_run_history.summary_json, '$.result.phase') IS NOT NULL
        AND json_extract(excluded.summary_json, '$.result.phase') IS NULL)
    THEN excluded.summary_json ELSE review_run_history.summary_json END,
  findings_json = CASE WHEN excluded.updated_at > review_run_history.updated_at
    OR (json_extract(review_run_history.summary_json, '$.result.phase') IS NOT NULL
        AND json_extract(excluded.summary_json, '$.result.phase') IS NULL)
    THEN excluded.findings_json ELSE review_run_history.findings_json END,
  metrics_json = CASE
    WHEN json_extract(excluded.metrics_json, '$.turns') >
         COALESCE(json_extract(review_run_history.metrics_json, '$.turns'), -1)
    THEN excluded.metrics_json ELSE review_run_history.metrics_json END
WHERE (excluded.updated_at > review_run_history.updated_at
       AND json_extract(review_run_history.summary_json, '$.result.failed') IS NULL
       AND (json_extract(review_run_history.summary_json, '$.result.phase') IS NOT NULL
            OR json_extract(excluded.summary_json, '$.result.phase') IS NULL)
       AND (review_run_history.findings_json IS NULL OR excluded.findings_json IS NOT NULL))
   OR (excluded.updated_at = review_run_history.updated_at
       AND ((review_run_history.metrics_json IS NULL AND excluded.metrics_json IS NOT NULL)
         OR (json_extract(review_run_history.summary_json, '$.result.phase') IS NOT NULL
             AND json_extract(excluded.summary_json, '$.result.phase') IS NULL)));
