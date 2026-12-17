SELECT
  server_id AS serverId,
  short_id AS shortId,
  name,
  endpoint,
  enabled,
  revision,
  catalog_digest AS catalogDigest,
  catalog_version AS catalogVersion,
  inspected_at AS inspectedAt,
  inspection_error AS inspectionError,
  stale,
  icon_data_url AS iconDataUrl,
  sync_enabled AS syncEnabled,
  sync_tool_ids_json AS syncToolIdsJson,
  sync_read_only AS syncReadOnly,
  sync_credential_id AS syncCredentialId,
  sync_version AS syncVersion,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM mcp_servers
WHERE server_id = :serverId;
