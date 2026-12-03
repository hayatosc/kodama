-- When the grace period of a deleting agent ends and its purge may start.
ALTER TABLE agents ADD COLUMN purge_after INTEGER;
-- When a deleting agent's object last confirmed it stopped; NULL means the stop is retried.
ALTER TABLE agents ADD COLUMN object_stopped_at INTEGER;
-- When the stop was last retried, so failing stops take turns with the others.
ALTER TABLE agents ADD COLUMN stop_attempted_at INTEGER;
-- When the purge last tried this agent, so failing agents take turns with the others.
ALTER TABLE agents ADD COLUMN purge_attempted_at INTEGER;

-- A write to a working agent opens a fence first and closes it last in the same batch, so the
-- batch rolls back when the agent started deleting after it was read.
CREATE TABLE agent_write_fences (
  operation_id TEXT PRIMARY KEY NOT NULL,
  admitted BOOL NOT NULL CHECK (admitted IN (0, 1)),
  CONSTRAINT agent_write_admitted CHECK (admitted = 1)
);
