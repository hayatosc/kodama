INSERT INTO kodama_workspace_routes (
  message_id,
  state,
  candidates_json,
  selected_json,
  created_at,
  updated_at
) VALUES (
  :messageId,
  'selecting',
  :candidatesJson,
  NULL,
  :now,
  :now
);
