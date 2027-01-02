-- A reply can beat the interruption record or another lane's smaller cumulative snapshot.
INSERT INTO review_run_history (repo, pr_number, started_at, updated_at, summary_json, metrics_json)
VALUES (:repo, :prNumber, :startedAt, :updatedAt, :summaryJson, :metricsJson)
ON CONFLICT (repo, pr_number, started_at) DO UPDATE SET
  metrics_json = excluded.metrics_json
WHERE json_extract(excluded.metrics_json, '$.turns') >
      COALESCE(json_extract(review_run_history.metrics_json, '$.turns'), -1);
