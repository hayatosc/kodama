SELECT
  head,
  summary,
  attachments_json AS attachmentsJson,
  before_json AS beforeJson,
  after_json AS afterJson,
  updated_at AS updatedAt
FROM kodama_background_retained
WHERE conversation_id = :conversationId AND head = :head;
