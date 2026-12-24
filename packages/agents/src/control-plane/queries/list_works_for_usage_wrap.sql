SELECT work_id AS workId, assignee_agent_id AS assigneeAgentId FROM works WHERE work_id <= :cursor ORDER BY work_id ASC LIMIT :limit;
