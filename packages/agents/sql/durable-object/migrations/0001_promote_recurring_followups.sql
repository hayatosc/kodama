UPDATE kodama_scheduled_tasks
SET category = 'schedule'
WHERE category = 'followup' AND json_extract(rule, '$.kind') IN ('interval', 'cron');
