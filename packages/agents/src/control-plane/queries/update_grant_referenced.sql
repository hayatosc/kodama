UPDATE credential_grants
SET unreferenced_since = NULL, reference_generation = reference_generation + 1
WHERE credential_id = :credentialId AND agent_id = :agentId;
