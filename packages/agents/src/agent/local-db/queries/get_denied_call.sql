SELECT
  approval_id AS approvalId
FROM kodama_deferred_calls
WHERE tool_name = :toolName
  AND arguments_json = :argumentsJson
  AND state = 'denied'
LIMIT 1;
