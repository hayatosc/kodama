CREATE INDEX memory_ledger_conflicts_by_run ON memory_ledger (run_id) WHERE action = 'conflict';
