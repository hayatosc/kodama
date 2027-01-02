SELECT
  approval_id AS approvalId,
  tool_name AS toolName,
  tool_digest AS toolDigest,
  arguments_json AS argumentsJson,
  input_entries AS inputEntries,
  decision_version AS decisionVersion,
  agent_permissions AS agentPermissions,
  agent_avatar_json AS agentAvatarJson,
  reason,
  source_task AS sourceTask,
  state,
  operator_note AS operatorNote,
  created_at AS createdAt,
  expires_at AS expiresAt,
  decided_at AS decidedAt
FROM kodama_deferred_calls
WHERE approval_id = :approvalId;
