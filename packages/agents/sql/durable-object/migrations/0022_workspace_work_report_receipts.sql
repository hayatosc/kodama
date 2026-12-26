ALTER TABLE kodama_workspace_messages ADD COLUMN work_id TEXT;
ALTER TABLE kodama_workspace_messages ADD COLUMN work_report_receipt TEXT;
CREATE UNIQUE INDEX kodama_workspace_messages_work_id ON kodama_workspace_messages (work_id) WHERE work_id IS NOT NULL;
CREATE UNIQUE INDEX kodama_workspace_messages_work_report_receipt ON kodama_workspace_messages (work_report_receipt) WHERE work_report_receipt IS NOT NULL;
