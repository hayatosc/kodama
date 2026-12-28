INSERT INTO audit_log (op_id, at, source, action, target_kind, target_id, detail_json)
SELECT :opId, :at, :source, 'handoff.confirm', 'agent', :agentId, :detailJson
WHERE changes() = 1 AND EXISTS (
  SELECT 1 FROM handoffs
  WHERE handoff_key = :handoffKey AND state = 'sending' AND revision = :revision
)
ON CONFLICT (op_id) DO NOTHING;
