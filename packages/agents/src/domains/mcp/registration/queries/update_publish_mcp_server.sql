UPDATE mcp_servers
SET catalog_digest = :catalogDigest,
    catalog_version = :catalogVersion,
    inspected_at = :inspectedAt,
    inspection_error = NULL,
    stale = :stale,
    icon_data_url = :iconDataUrl::nullable(text),
    updated_at = :updatedAt,
    enabled = NOT explicitly_disabled
WHERE server_id = :serverId
  AND revision = :revision;
