INSERT INTO agents (
  agent_id,
  object_name,
  kind,
  display_name,
  avatar_json,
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
  :avatarJson::nullable(text),
  :status,
  :currentVersion,
  :createdAt,
  :updatedAt
);
