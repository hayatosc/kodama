ALTER TABLE kodama_workspace_turns ADD COLUMN optional INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kodama_workspace_turns ADD COLUMN declined INTEGER NOT NULL DEFAULT 0;
