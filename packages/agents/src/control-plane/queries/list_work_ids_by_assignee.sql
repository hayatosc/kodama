SELECT work_id AS workId FROM works WHERE assignee_agent_id = :assigneeAgentId ORDER BY created_at ASC, work_id ASC;
