SELECT approval_id AS approvalId
FROM kodama_deferred_calls
WHERE input_entries = :inputs
LIMIT 1;
