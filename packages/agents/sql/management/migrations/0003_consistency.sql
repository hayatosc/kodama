-- When the consistency check first found a grant nothing uses; it is removed 30 days later.
ALTER TABLE credential_grants ADD COLUMN unreferenced_since INTEGER;
-- Moves on every reference write, so the check marks a grant unused only when no reference was made
-- since it read the grant.
ALTER TABLE credential_grants ADD COLUMN reference_generation INTEGER NOT NULL DEFAULT 0;
-- Set anew each time a grant is created, so a check that read a grant removed and granted again
-- since, whose generation starts over, does not mark the new grant.
ALTER TABLE credential_grants ADD COLUMN grant_id TEXT;
UPDATE credential_grants SET grant_id = lower(hex(randomblob(16))) WHERE grant_id IS NULL;

-- SQLite cannot change a CHECK constraint in place, so the table is rebuilt with the new keys.
CREATE TABLE system_settings_next (
  key TEXT PRIMARY KEY NOT NULL CHECK (key IN ('install_id', 'reconcile_cursor', 'usage_sweep_cursor', 'consistency_report')),
  value_json TEXT NOT NULL
);
INSERT INTO system_settings_next (key, value_json) SELECT key, value_json FROM system_settings;
DROP TABLE system_settings;
ALTER TABLE system_settings_next RENAME TO system_settings;

-- Where each consistency check continues. A run moves a check's row only from the cursor it read,
-- so overlapping runs never move another check's cursor back.
CREATE TABLE consistency_cursors (
  check_name TEXT PRIMARY KEY NOT NULL,
  cursor TEXT NOT NULL
);

-- The purge run holding a deleting agent, so the cron and a manual check never advance the same
-- purge at once; a lease past purge_lease_until is free again.
ALTER TABLE agents ADD COLUMN purge_lease_id TEXT;
ALTER TABLE agents ADD COLUMN purge_lease_until INTEGER;
