WITH input AS (
  SELECT :expectedCatalogVersion::nullable(int) AS expected_catalog_version
)
UPDATE mcp_servers
SET sync_enabled = 1,
    sync_tool_ids_json = :syncToolIdsJson,
    sync_read_only = :syncReadOnly,
    sync_credential_id = :syncCredentialId::nullable(text),
    sync_version = sync_version + 1,
    updated_at = :updatedAt
WHERE server_id = :serverId
  AND revision = :revision
  AND sync_version = :expectedSyncVersion
  AND (
    (SELECT expected_catalog_version FROM input) IS NULL OR
    catalog_version = (SELECT expected_catalog_version FROM input)
  );
