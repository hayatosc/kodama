SELECT
  tool_id AS toolId,
  server_id AS serverId,
  remote_name AS remoteName,
  model_name AS modelName,
  server_revision AS serverRevision,
  digest,
  definition_json AS definitionJson,
  rejection,
  present
FROM mcp_tools
JOIN mcp_servers USING (server_id)
WHERE server_id = :serverId
  AND catalog_digest IS NOT NULL
  AND present = 1;
