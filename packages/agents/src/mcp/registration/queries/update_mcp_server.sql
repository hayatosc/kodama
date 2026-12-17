UPDATE mcp_servers
SET name = :name,
    endpoint = :endpoint,
    enabled = :enabled,
    explicitly_disabled = COALESCE(:explicitlyDisabled::nullable(integer), explicitly_disabled),
    revision = :revision,
    catalog_digest = :catalogDigest::nullable(text),
    icon_data_url = :iconDataUrl::nullable(text),
    catalog_version = :catalogVersion,
    updated_at = :updatedAt
WHERE server_id = :serverId;
