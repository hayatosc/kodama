SELECT
  approval_id AS approvalId,
  tool_name AS toolName,
  reason,
  created_at AS createdAt
FROM kodama_deferred_calls
WHERE state = 'pending' AND expires_at > :now
ORDER BY created_at ASC;
