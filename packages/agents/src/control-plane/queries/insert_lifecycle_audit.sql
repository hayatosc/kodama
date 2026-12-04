INSERT INTO audit_log (op_id, at, source, action, target_kind, target_id, detail_json)
SELECT :opId::text, :at::int, :source::text, :action::text, 'agent', agent_id, :detailJson::text
FROM agents
WHERE agent_id = :agentId AND status = :expected AND updated_at = :expectedAt
ON CONFLICT (op_id) DO NOTHING;
