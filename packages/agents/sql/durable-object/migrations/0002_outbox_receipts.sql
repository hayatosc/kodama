CREATE TABLE kodama_outbox_receipts (
  source_id TEXT PRIMARY KEY NOT NULL
) WITHOUT ROWID;

INSERT INTO kodama_outbox_receipts (source_id)
SELECT source_id FROM kodama_notifications WHERE source = 'outbox';
