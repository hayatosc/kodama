WITH input AS (
  SELECT :resetSyncPolicy::int AS reset_sync_policy
)
UPDATE mcp_servers
SET name = :name,
    endpoint = :endpoint,
    enabled = :enabled,
    explicitly_disabled = COALESCE(:explicitlyDisabled::nullable(integer), explicitly_disabled),
    revision = :revision,
    catalog_digest = :catalogDigest::nullable(text),
    icon_data_url = :iconDataUrl::nullable(text),
    inspected_at = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN NULL ELSE inspected_at END,
    inspection_error = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN NULL ELSE inspection_error END,
    stale = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN 0 ELSE stale END,
    sync_enabled = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN 0 ELSE sync_enabled END,
    sync_tool_ids_json = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN NULL ELSE sync_tool_ids_json END,
    sync_read_only = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN 1 ELSE sync_read_only END,
    sync_credential_id = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN NULL ELSE sync_credential_id END,
    sync_version = CASE WHEN (SELECT reset_sync_policy FROM input) = 1 THEN sync_version + 1 ELSE sync_version END,
    catalog_version = :catalogVersion,
    updated_at = :updatedAt
WHERE server_id = :serverId;
