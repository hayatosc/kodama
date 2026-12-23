INSERT INTO kodama_workspace_routes (
  message_id,
  state,
  candidates_json,
  generations_json,
  selected_json,
  created_at,
  updated_at
) VALUES (
  :messageId,
  'selecting',
  :candidatesJson,
  :generationsJson,
  NULL,
  :now,
  :now
);
