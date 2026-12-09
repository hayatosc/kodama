UPDATE kodama_scheduled_occurrences
SET id = :newId,
    state = 'dispatching', submission_id = NULL, admission_started = 0
WHERE id = :id AND state IN ('dispatching', 'submitted');
