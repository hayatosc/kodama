UPDATE mcp_servers
SET sync_enabled = 1,
    sync_tool_ids_json = :syncToolIdsJson,
    sync_read_only = :syncReadOnly,
    updated_at = :updatedAt
WHERE server_id = :serverId
  AND revision = :revision;
