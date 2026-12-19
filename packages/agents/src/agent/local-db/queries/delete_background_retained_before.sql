DELETE FROM kodama_background_retained
WHERE conversation_id = :conversationId AND head < :head;
