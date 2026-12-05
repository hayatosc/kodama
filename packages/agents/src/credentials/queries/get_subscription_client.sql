SELECT client_id AS clientId
FROM subscription_clients
WHERE credential_id = :credentialId;
