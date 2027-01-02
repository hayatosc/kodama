INSERT INTO kodama_outbox_receipts (source_id) VALUES (:sourceId)
ON CONFLICT (source_id) DO NOTHING
RETURNING source_id AS sourceId;
