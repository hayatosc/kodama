ALTER TABLE kodama_scheduled_tasks ADD COLUMN executions INTEGER NOT NULL DEFAULT 0;
UPDATE kodama_scheduled_tasks SET executions = (
  SELECT COUNT(*) FROM kodama_scheduled_occurrences WHERE task_id = kodama_scheduled_tasks.id
);
UPDATE kodama_scheduled_tasks SET next_due = NULL, state = 'completed'
WHERE executions >= 100 AND state IN ('active', 'paused');

CREATE TRIGGER charge_schedule_claim AFTER INSERT ON kodama_scheduled_occurrences
BEGIN
  UPDATE kodama_scheduled_tasks
  SET executions = CASE WHEN executions >= 100 THEN RAISE(ABORT, 'schedule_execution_limit') ELSE executions + 1 END
  WHERE id = NEW.task_id;
END;

CREATE TRIGGER exhaust_schedule_budget AFTER UPDATE OF next_due ON kodama_scheduled_tasks
WHEN NEW.executions >= 100 AND NEW.next_due IS NOT NULL
BEGIN
  UPDATE kodama_scheduled_tasks SET next_due = NULL WHERE id = NEW.id;
END;
