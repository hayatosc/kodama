SELECT t.source_entry AS source
FROM kodama_scheduled_tasks AS t
WHERE t.category = 'followup' AND t.session_mode = 'resume'
  AND (t.state IN ('active', 'paused') OR EXISTS (
    SELECT 1 FROM kodama_scheduled_occurrences AS o
    WHERE o.task_id = t.id AND o.state IN ('dispatching', 'submitted')
  ))
UNION
SELECT CAST(json_extract(input_entries, '$[#-1]') AS INTEGER) AS source
FROM kodama_deferred_calls
WHERE input_entries IS NOT NULL AND state IN ('pending', 'approved', 'denied')
  AND expires_at > :now;
