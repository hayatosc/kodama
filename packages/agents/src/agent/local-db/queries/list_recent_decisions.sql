SELECT approval_id AS approvalId, state
FROM kodama_deferred_calls
WHERE state <> 'pending'
ORDER BY COALESCE(decided_at, expires_at) DESC, approval_id DESC
LIMIT 100;
