CREATE TABLE system_settings_next (
  key TEXT PRIMARY KEY NOT NULL CHECK (key IN ('install_id', 'reconcile_cursor', 'usage_sweep_cursor', 'work_usage_sweep_cursor', 'consistency_report')),
  value_json TEXT NOT NULL
);
INSERT INTO system_settings_next (key, value_json) SELECT key, value_json FROM system_settings;
DROP TABLE system_settings;
ALTER TABLE system_settings_next RENAME TO system_settings;
