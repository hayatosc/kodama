INSERT INTO kodama_background_retained (
  conversation_id, head, summary, attachments_json, before_json, after_json, updated_at
) VALUES (
  :conversationId, :head, :summary, :attachmentsJson, :beforeJson, :afterJson, :updatedAt
)
ON CONFLICT (conversation_id, head) DO UPDATE SET
  summary = excluded.summary,
  attachments_json = excluded.attachments_json,
  before_json = excluded.before_json,
  after_json = excluded.after_json,
  updated_at = excluded.updated_at;
