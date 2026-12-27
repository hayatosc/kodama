DROP TRIGGER charge_schedule_claim;
DROP TRIGGER exhaust_schedule_budget;

CREATE TRIGGER charge_schedule_claim AFTER INSERT ON kodama_scheduled_occurrences
BEGIN
  UPDATE kodama_scheduled_tasks
  SET executions = CASE WHEN executions >= 365 THEN RAISE(ABORT, 'schedule_execution_limit') ELSE executions + 1 END
  WHERE id = NEW.task_id;
END;

CREATE TRIGGER exhaust_schedule_budget AFTER UPDATE OF next_due ON kodama_scheduled_tasks
WHEN NEW.executions >= 365 AND NEW.next_due IS NOT NULL
BEGIN
  UPDATE kodama_scheduled_tasks SET next_due = NULL WHERE id = NEW.id;
END;
