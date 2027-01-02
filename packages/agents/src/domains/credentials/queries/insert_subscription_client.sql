INSERT INTO subscription_clients (credential_id, client_id)
VALUES (:credentialId, :clientId)
ON CONFLICT (credential_id) DO NOTHING;
