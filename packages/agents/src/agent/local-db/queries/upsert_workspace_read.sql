INSERT INTO kodama_workspace_reads (
  reader_id,
  last_read_seq,
  updated_at
) VALUES (
  :readerId,
  :lastReadSeq,
  :updatedAt
)
ON CONFLICT(reader_id) DO UPDATE SET
  last_read_seq = MAX(kodama_workspace_reads.last_read_seq, excluded.last_read_seq),
  updated_at = excluded.updated_at;
