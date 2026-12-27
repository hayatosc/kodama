CREATE INDEX memory_ledger_by_run ON memory_ledger (run_id, action, target, target_id);
CREATE INDEX memory_records_by_run_scope ON memory_records (run_id, scope);
