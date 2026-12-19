ALTER TABLE kodama_scheduled_tasks ADD COLUMN executions INTEGER NOT NULL DEFAULT 0;
UPDATE kodama_scheduled_tasks SET executions = (
  SELECT COUNT(*) FROM kodama_scheduled_occurrences WHERE task_id = kodama_scheduled_tasks.id
);
UPDATE kodama_scheduled_tasks SET next_due = NULL, state = 'completed'
WHERE executions >= 100 AND state IN ('active', 'paused');
