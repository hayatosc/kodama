INSERT INTO review_run_history (
  repo, pr_number, started_at, updated_at, summary_json, findings_json, metrics_json
)
SELECT repo, pr_number, started_at, updated_at, summary_json, findings_json, :metricsJson::nullable(text)
FROM review_runs
WHERE repo = :repo AND pr_number = :prNumber
  AND started_at = :startedAt AND updated_at = :updatedAt
ON CONFLICT (repo, pr_number, started_at) DO UPDATE SET
  updated_at = excluded.updated_at,
  summary_json = excluded.summary_json,
  findings_json = excluded.findings_json,
  metrics_json = COALESCE(excluded.metrics_json, review_run_history.metrics_json)
WHERE excluded.updated_at > review_run_history.updated_at
  AND (review_run_history.findings_json IS NULL OR excluded.findings_json IS NOT NULL);
