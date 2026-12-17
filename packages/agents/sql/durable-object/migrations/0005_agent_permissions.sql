ALTER TABLE kodama_deferred_calls ADD COLUMN agent_permissions TEXT
  CHECK (agent_permissions IN ('standard', 'ask', 'web'));
