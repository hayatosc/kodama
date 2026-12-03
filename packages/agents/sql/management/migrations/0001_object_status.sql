-- The state a working agent's object last confirmed taking from the registry, with the row's
-- updated_at at that time; reconciliation syncs the object again while this differs from status.
ALTER TABLE agents ADD COLUMN object_status TEXT CHECK (object_status IN ('provisioning', 'active', 'pausing', 'paused', 'archived', 'deleting', 'deleted'));
