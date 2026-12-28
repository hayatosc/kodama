UPDATE handoffs SET
  source_submission_ids_json = :sourceSubmissionIdsJson,
  state = :state,
  action = :action,
  candidate_workspace_ids_json = :candidateWorkspaceIdsJson,
  selected_workspace_id = :selectedWorkspaceId,
  new_workspace_json = :newWorkspaceJson,
  request_text = :requestText,
  summary = :summary,
  receipt_message_id = :receiptMessageId,
  result_workspace_id = :resultWorkspaceId,
  result_message_id = :resultMessageId,
  destination_link = :destinationLink,
  error = :error,
  revision = :revision,
  updated_at = :updatedAt
WHERE handoff_key = :handoffKey AND revision = :expectedRevision
  AND NOT EXISTS (
    SELECT 1 FROM audit_log claim
    WHERE claim.op_id = :claimOpId::nullable(text) AND claim.detail_json != :claimDetailJson::nullable(text)
  );
