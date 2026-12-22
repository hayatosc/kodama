CREATE TABLE system_settings_next (
  key TEXT PRIMARY KEY NOT NULL CHECK (key IN ('install_id', 'reconcile_cursor', 'usage_sweep_cursor', 'consistency_report', 'main_agent_id')),
  value_json TEXT NOT NULL
);
INSERT INTO system_settings_next (key, value_json) SELECT key, value_json FROM system_settings;

INSERT INTO system_settings_next (key, value_json)
SELECT 'main_agent_id', json_quote(agent_id)
FROM agents
WHERE kind = 'working' AND status NOT IN ('deleting', 'deleted')
ORDER BY
  CASE
    WHEN slug = 'assistant' THEN 0
    WHEN agent_id = (SELECT target_id FROM audit_log WHERE op_id = 'agent.create:installation:seed') THEN 1
    ELSE 2
  END,
  created_at DESC,
  agent_id DESC
LIMIT 1;

DROP TABLE system_settings;
ALTER TABLE system_settings_next RENAME TO system_settings;

DROP INDEX agents_slug_unique;
ALTER TABLE agents DROP COLUMN slug;
