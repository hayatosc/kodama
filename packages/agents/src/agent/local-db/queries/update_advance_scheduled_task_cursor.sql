UPDATE kodama_scheduled_tasks
SET cursor = :cursor, next_due = :nextDue, executions = executions + 1
WHERE id = :id;
