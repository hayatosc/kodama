INSERT INTO audit_log (op_id, at, source, action, target_kind, target_id, detail_json)
SELECT :opId, :at, :source, 'agent.main', 'agent', :agentId, :detailJson
WHERE EXISTS (
  SELECT 1 FROM main_agent
  WHERE singleton = 1 AND agent_id = :agentId AND generation = :generation
)
ON CONFLICT (op_id) DO NOTHING;
