CREATE TABLE review_run_history (
  repo TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  findings_json TEXT,
  metrics_json TEXT,
  PRIMARY KEY (repo, pr_number, started_at)
);

INSERT INTO review_run_history (repo, pr_number, started_at, updated_at, summary_json, findings_json)
SELECT repo, pr_number, started_at, updated_at, summary_json, findings_json FROM review_runs;
