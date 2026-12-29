SELECT work_id AS workId FROM works WHERE assignee_agent_id = :assigneeAgentId AND work_id > :after ORDER BY work_id ASC LIMIT :limit;
