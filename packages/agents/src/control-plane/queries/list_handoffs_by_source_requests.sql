SELECT
  handoff_key AS handoffKey,
  source_agent_id AS sourceAgentId,
  source_request_id AS sourceRequestId,
  source_submission_ids_json AS sourceSubmissionIdsJson,
  main_agent_id AS mainAgentId,
  main_generation AS mainGeneration,
  state,
  action,
  candidate_workspace_ids_json AS candidateWorkspaceIdsJson,
  selected_workspace_id AS selectedWorkspaceId,
  new_workspace_json AS newWorkspaceJson,
  request_text AS requestText,
  summary,
  receipt_message_id AS receiptMessageId,
  result_workspace_id AS resultWorkspaceId,
  result_message_id AS resultMessageId,
  destination_link AS destinationLink,
  error,
  revision,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM handoffs
WHERE source_agent_id = :sourceAgentId
  AND source_request_id IN (SELECT value FROM json_each(:requestIdsJson))
ORDER BY updated_at DESC, handoff_key DESC
LIMIT :limit;
