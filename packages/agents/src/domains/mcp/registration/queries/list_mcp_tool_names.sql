SELECT
  t.model_name AS modelName,
  t.remote_name AS remoteName,
  s.name AS serverName
FROM mcp_tools AS t
INNER JOIN mcp_servers AS s ON s.server_id = t.server_id;
