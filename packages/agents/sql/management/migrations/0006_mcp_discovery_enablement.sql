ALTER TABLE mcp_servers ADD COLUMN explicitly_disabled BOOL NOT NULL DEFAULT 0 CHECK (explicitly_disabled IN (0, 1));

-- Before disable intent was tracked, only a pristine registration is known to be awaiting its first inspection.
UPDATE mcp_servers SET explicitly_disabled = 1 WHERE enabled = 0 AND (catalog_version > 0 OR revision > 1);
