UPDATE mcp_servers
SET name = :name,
    endpoint = :endpoint,
    enabled = :enabled,
    explicitly_disabled = COALESCE(:explicitlyDisabled::nullable(integer), explicitly_disabled),
    revision = :revision,
    catalog_digest = :catalogDigest::nullable(text),
    icon_data_url = :iconDataUrl::nullable(text),
    sync_enabled = :syncEnabled,
    sync_tool_ids_json = :syncToolIdsJson::nullable(text),
    sync_read_only = :syncReadOnly,
    catalog_version = :catalogVersion,
    updated_at = :updatedAt
WHERE server_id = :serverId;
