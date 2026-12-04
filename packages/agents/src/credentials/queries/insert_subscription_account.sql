INSERT INTO subscription_accounts (credential_id, client_id, account_ref)
VALUES (:credentialId, :clientId, :accountRef::nullable(text))
ON CONFLICT (credential_id) DO NOTHING;
