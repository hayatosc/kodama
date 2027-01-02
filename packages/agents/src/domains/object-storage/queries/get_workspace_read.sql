SELECT last_read_seq AS lastReadSeq
FROM kodama_workspace_reads
WHERE reader_id = :readerId;
