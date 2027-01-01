SELECT
  COALESCE((SELECT MAX(seq) FROM kodama_workspace_messages), 0) AS lastMessageSeq,
  COALESCE((SELECT last_read_seq FROM kodama_workspace_reads WHERE reader_id = 'operator'), 0) AS readPosition,
  (SELECT COUNT(*) FROM kodama_workspace_turns WHERE state IN ('pending', 'running')) AS activeTurnCount;
