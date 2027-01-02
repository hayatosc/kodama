DELETE FROM kodama_workspace_member_rollback
WHERE agent_id IN (SELECT value FROM json_each(:agentIdsJson));
