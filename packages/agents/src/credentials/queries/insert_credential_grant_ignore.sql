INSERT INTO credential_grants (credential_id, agent_id, grant_id)
VALUES (:credentialId, :agentId, lower(hex(randomblob(16))))
ON CONFLICT (credential_id, agent_id) DO NOTHING;
