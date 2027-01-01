INSERT INTO review_runs (repo, pr_number, started_at, updated_at, summary_json, findings_json)
VALUES (:repo, :prNumber, :startedAt, :updatedAt, :summaryJson, :findingsJson)
ON CONFLICT (repo, pr_number) DO UPDATE SET
  started_at = excluded.started_at,
  updated_at = excluded.updated_at,
  summary_json = excluded.summary_json,
  findings_json = excluded.findings_json
WHERE excluded.started_at > review_runs.started_at
   OR (excluded.started_at = review_runs.started_at
       AND json_extract(review_runs.summary_json, '$.result.failed') IS NULL
       AND (json_extract(review_runs.summary_json, '$.result.phase') IS NOT NULL
            OR json_extract(excluded.summary_json, '$.result.phase') IS NULL)
       AND (excluded.updated_at > review_runs.updated_at
       OR (excluded.updated_at = review_runs.updated_at
           AND json_extract(review_runs.summary_json, '$.result.phase') IS NOT NULL
           AND json_extract(excluded.summary_json, '$.result.phase') IS NULL)));
