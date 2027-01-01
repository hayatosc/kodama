SELECT findings_json AS findingsJson
FROM review_runs
WHERE repo = :repo AND pr_number = :prNumber
  AND started_at = :startedAt AND updated_at = :updatedAt;
