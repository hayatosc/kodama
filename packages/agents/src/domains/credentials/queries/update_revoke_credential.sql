WITH input AS (SELECT :reviewedAgents::nullable(text) AS reviewedAgents)
UPDATE credentials
SET status = 'revoked',
    ciphertext = NULL,
    iv = NULL,
    wrapped_dek = NULL,
    wrap_iv = NULL,
    revoked_at = :revokedAt,
    lease_id = NULL,
    lease_expires_at = NULL
WHERE credential_id = :credentialId
  AND status != 'revoked'
  AND (SELECT reviewedAgents IS NULL OR reviewedAgents = (
    SELECT json_group_array(agent_id) FROM (
      -- The same desired/applied versions and lifecycle states as list_provider_agents.sql.
      SELECT DISTINCT a.agent_id
      FROM agents a
      INNER JOIN agent_config_versions v
        ON v.agent_id = a.agent_id AND v.version IN (a.current_version, a.applied_version)
      WHERE json_extract(v.settings_json, '$.model.provider') = credentials.provider
        AND a.status NOT IN ('deleting', 'deleted')
      ORDER BY a.agent_id
    )
  ) FROM input);
