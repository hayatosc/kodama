UPDATE credential_grants
SET unreferenced_since = NULL
WHERE credential_id = :credentialId AND agent_id = :agentId;
