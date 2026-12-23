CREATE TABLE kodama_workspace_routes (
  message_id TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('selecting', 'planning', 'planned', 'cancelled', 'failed')),
  candidates_json TEXT NOT NULL,
  generations_json TEXT NOT NULL DEFAULT '{}',
  selected_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE kodama_workspace_messages ADD COLUMN silence INTEGER NOT NULL DEFAULT 0;

CREATE TABLE kodama_workspace_member_rollback (
  agent_id TEXT PRIMARY KEY NOT NULL,
  participation TEXT NOT NULL,
  generation INTEGER NOT NULL
);

CREATE TRIGGER kodama_workspace_members_rollback_delete
AFTER DELETE ON kodama_workspace_members
BEGIN
  INSERT OR REPLACE INTO kodama_workspace_member_rollback (agent_id, participation, generation)
  VALUES (OLD.agent_id, OLD.participation, OLD.generation);
END;

CREATE TRIGGER kodama_workspace_members_rollback_insert
AFTER INSERT ON kodama_workspace_members
BEGIN
  UPDATE kodama_workspace_members
  SET participation = COALESCE(
        (SELECT participation FROM kodama_workspace_member_rollback WHERE agent_id = NEW.agent_id),
        NEW.participation
      ),
      generation = CASE
        WHEN NEW.generation = 1 THEN COALESCE(
          (SELECT generation FROM kodama_workspace_member_rollback WHERE agent_id = NEW.agent_id),
          NEW.generation
        )
        ELSE NEW.generation
      END
  WHERE agent_id = NEW.agent_id
    AND NEW.generation = 1
    AND EXISTS (
      SELECT 1 FROM kodama_workspace_member_rollback WHERE agent_id = NEW.agent_id
    );
  DELETE FROM kodama_workspace_member_rollback WHERE agent_id = NEW.agent_id;
END;
