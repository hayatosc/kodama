INSERT INTO agents (
  agent_id,
  object_name,
  kind,
  display_name,
  status,
  current_version,
  created_at,
  updated_at
)
VALUES (
  :agentId,
  :objectName,
  :kind,
  :displayName,
  :status,
  :currentVersion,
  :createdAt,
  :updatedAt
);
