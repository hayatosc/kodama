ALTER TABLE kodama_workspace ADD COLUMN membership_generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kodama_workspace_members ADD COLUMN participation TEXT NOT NULL DEFAULT 'normal' CHECK (participation IN ('proactive', 'normal', 'quiet', 'mentioned'));
ALTER TABLE kodama_workspace_members ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kodama_workspace_messages ADD COLUMN everyone INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kodama_workspace_turns ADD COLUMN round_id TEXT NOT NULL DEFAULT '';
ALTER TABLE kodama_workspace_turns ADD COLUMN slot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE kodama_workspace_turns ADD COLUMN member_generation INTEGER NOT NULL DEFAULT 1;
