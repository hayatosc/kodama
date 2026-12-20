UPDATE kodama_scheduled_tasks
SET
  arguments = :arguments,
  instruction = :instruction,
  rule = :ruleJson,
  category = 'schedule',
  followup_hop = 0,
  session_mode = :sessionMode,
  state = :state,
  next_due = :nextDue,
  cursor = NULL,
  executions = :executions
WHERE id = :id
RETURNING
  id,
  source_task AS sourceTask,
  source_entry AS sourceEntry,
  arguments,
  instruction,
  rule AS ruleJson,
  category,
  followup_hop AS followupHop,
  session_mode AS sessionMode,
  state,
  next_due AS nextDue,
  cursor,
  created_at AS createdAt;
