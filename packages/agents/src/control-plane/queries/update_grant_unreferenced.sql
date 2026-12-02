UPDATE credential_grants
SET unreferenced_since = :since
WHERE credential_id = :credentialId AND agent_id = :agentId AND unreferenced_since IS NULL;
