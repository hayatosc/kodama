WITH RECURSIVE walk (agentId, n) AS (
  SELECT :cursor::text, 0
  UNION ALL
  SELECT
    NULLIF(
      min(
        COALESCE(
          (
            SELECT substr(scope, 7) FROM memory_records
            WHERE scope > 'agent:' || walk.agentId AND scope < 'agent;'
            ORDER BY scope LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT substr(scope, 7) FROM scope_revisions
            WHERE scope > 'agent:' || walk.agentId AND scope < 'agent;'
            ORDER BY scope LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT agent_id FROM skills
            WHERE agent_id > walk.agentId ORDER BY agent_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT agent_id FROM task_progress
            WHERE agent_id > walk.agentId ORDER BY agent_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT agent_id FROM extraction_checkpoints
            WHERE agent_id > walk.agentId ORDER BY agent_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT agent_id FROM archive_segments
            WHERE agent_id > walk.agentId ORDER BY agent_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT target_id FROM revision_claims
            WHERE target = 'checkpoint' AND target_id > walk.agentId
              AND target_id NOT LIKE 'workspace:%'
            ORDER BY target_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT substr(target_id, 1, instr(target_id, '/') - 1) FROM revision_claims
            WHERE target = 'skill' AND target_id > walk.agentId || '0'
            ORDER BY target_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT substr(target_id, 1, instr(target_id, '/') - 1) FROM revision_claims
            WHERE target = 'task' AND target_id > walk.agentId || '0'
            ORDER BY target_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT substr(target_id, 1, instr(target_id, '/') - 1) FROM memory_ledger
            WHERE target = 'skill' AND target_id > walk.agentId || '0'
            ORDER BY target_id LIMIT 1
          ),
          '~'
        ),
        COALESCE(
          (
            SELECT substr(target_id, 1, instr(target_id, '/') - 1) FROM memory_ledger
            WHERE target = 'task' AND target_id > walk.agentId || '0'
            ORDER BY target_id LIMIT 1
          ),
          '~'
        )
      ),
      '~'
    ),
    n + 1
  FROM walk
  WHERE walk.agentId IS NOT NULL AND n < :limit::int
)
SELECT agentId
FROM walk
WHERE n > 0 AND agentId IS NOT NULL
ORDER BY n;
