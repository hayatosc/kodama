SELECT
  call_id AS callId,
  run_id AS runId,
  tool_id AS toolId,
  state,
  failure,
  created_at AS createdAt,
  completed_at AS completedAt,
  rowid IN (SELECT MAX(rowid) FROM kodama_mcp_calls GROUP BY tool_id) AS latestForTool
FROM kodama_mcp_calls
WHERE state != 'running' AND created_at < :before;
