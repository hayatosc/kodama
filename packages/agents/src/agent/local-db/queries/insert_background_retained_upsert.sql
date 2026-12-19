INSERT INTO kodama_background_retained (
  conversation_id, head, before_json, after_json, updated_at
) VALUES (
  :conversationId, :head, :beforeJson, :afterJson, :updatedAt
)
ON CONFLICT (conversation_id) DO UPDATE SET
  head = excluded.head,
  before_json = excluded.before_json,
  after_json = excluded.after_json,
  updated_at = excluded.updated_at;
