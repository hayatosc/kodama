SELECT summary_json AS summaryJson
FROM review_runs
ORDER BY updated_at DESC, repo, pr_number;
