SELECT
  message_id AS messageId,
  state,
  candidates_json AS candidatesJson,
  selected_json AS selectedJson,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM kodama_workspace_routes
WHERE message_id = :messageId;
