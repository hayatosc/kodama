WITH input AS (
  SELECT
    :serverId::text AS serverId,
    :syncVersion::integer AS syncVersion,
    :revision::integer AS revision,
    :requireEnabled::integer AS requireEnabled,
    :requireSyncEnabled::integer AS requireSyncEnabled,
    :expectedCatalogVersion::nullable(integer) AS expectedCatalogVersion
)
INSERT INTO mcp_commits (operation_id, authorized, created_at)
SELECT :operationId, EXISTS (
  SELECT 1
  FROM mcp_servers
  WHERE server_id = input.serverId
    AND (input.requireSyncEnabled = 0 OR sync_enabled = 1)
    AND sync_version = input.syncVersion
    AND revision = input.revision
    AND (input.expectedCatalogVersion IS NULL OR catalog_version = input.expectedCatalogVersion)
    AND (input.requireEnabled = 0 OR enabled = 1)
), :createdAt
FROM input;
