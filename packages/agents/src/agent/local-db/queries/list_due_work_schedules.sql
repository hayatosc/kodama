SELECT * FROM workspace_work_schedules WHERE workspace_id = :workspaceId AND state = 'active' AND next_due IS NOT NULL AND next_due <= :now ORDER BY next_due ASC LIMIT 20
