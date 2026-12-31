WITH input AS (
  SELECT :agentId::nullable(text) AS agentId
)
SELECT
  COALESCE(SUM(d.attempts), 0) AS attempts,
  COALESCE(SUM(d.failed), 0) AS failed,
  COALESCE(SUM(CASE WHEN d.usage_state = 'unknown' THEN d.attempts ELSE 0 END), 0) AS unknown,
  COALESCE(SUM(CASE WHEN d.usage_state = 'reported' THEN d.attempts ELSE 0 END), 0) AS reported,
  COALESCE(SUM(CASE WHEN d.usage_state = 'partial' THEN d.attempts ELSE 0 END), 0) AS partial,
  COALESCE(SUM(CASE WHEN d.usage_state IN ('reported', 'partial') THEN d.total_tokens ELSE 0 END), 0) AS totalTokens,
  COALESCE(SUM(CASE WHEN d.usage_state IN ('reported', 'partial') AND d.credential_kind = 'api_key' THEN d.cost_usd ELSE 0 END), 0) AS payAsYouGoCatalogCostUsd,
  COALESCE(SUM(CASE WHEN d.usage_state IN ('reported', 'partial') AND d.credential_kind = 'oauth_subscription' THEN d.cost_usd ELSE 0 END), 0) AS subscriptionApiEquivalentUsd
FROM usage_daily d
CROSS JOIN input
WHERE d.day >= :fromDay
  AND d.day < :toDay
  AND (input.agentId IS NULL OR d.charged_agent_id = input.agentId);
