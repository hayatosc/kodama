SELECT
  approval_id AS approvalId,
  tool_name AS toolName,
  tool_digest AS toolDigest
FROM kodama_deferred_calls
WHERE state IN ('pending', 'approved')
  AND tool_name NOT IN ('mcp_registration', 'create_agent')
  AND (tool_digest IS NOT NULL OR tool_name LIKE 'mcp_%');
