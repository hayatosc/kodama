ALTER TABLE workspace_files ADD COLUMN ever_ready INTEGER NOT NULL DEFAULT 0;
UPDATE workspace_files SET ever_ready = 1 WHERE state IN ('ready', 'deleting', 'deleted');
