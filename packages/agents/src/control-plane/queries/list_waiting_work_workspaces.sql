SELECT DISTINCT w.workspace_id AS workspaceId FROM works w JOIN workspaces s ON s.workspace_id = w.workspace_id WHERE s.status = 'active' AND w.status IN ('waiting_input', 'waiting_approval');
