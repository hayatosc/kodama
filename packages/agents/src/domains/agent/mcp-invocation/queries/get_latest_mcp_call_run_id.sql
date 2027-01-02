SELECT run_id AS runId
FROM kodama_mcp_calls
WHERE tool_id = :toolId
ORDER BY rowid DESC
LIMIT 1;
