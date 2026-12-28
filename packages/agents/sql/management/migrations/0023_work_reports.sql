ALTER TABLE works ADD COLUMN report_state TEXT NOT NULL DEFAULT 'none';
ALTER TABLE works ADD COLUMN report_text TEXT;
ALTER TABLE works ADD COLUMN report_message_id TEXT;
ALTER TABLE works ADD COLUMN report_error TEXT;
