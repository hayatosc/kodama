CREATE TABLE system_settings_next (
  key TEXT PRIMARY KEY NOT NULL CHECK (key IN ('install_id', 'reconcile_cursor', 'usage_sweep_cursor', 'work_usage_sweep_cursor', 'consistency_report', 'review_settings')),
  value_json TEXT NOT NULL
);
INSERT INTO system_settings_next (key, value_json) SELECT key, value_json FROM system_settings;
DROP TABLE system_settings;
ALTER TABLE system_settings_next RENAME TO system_settings;

CREATE TABLE review_runs (
  repo TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  findings_json TEXT,
  PRIMARY KEY (repo, pr_number)
);
-- Cover dashboard polls without reading the rows containing findings.
CREATE INDEX review_runs_recent ON review_runs (updated_at DESC, repo, pr_number, summary_json);
