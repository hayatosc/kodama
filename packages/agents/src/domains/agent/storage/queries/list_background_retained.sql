SELECT
  head,
  before_json AS beforeJson,
  after_json AS afterJson
FROM kodama_background_retained
WHERE conversation_id = :conversationId
ORDER BY head DESC;
