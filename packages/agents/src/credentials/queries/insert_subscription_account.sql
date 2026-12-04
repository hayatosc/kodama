INSERT INTO subscription_accounts (credential_id, account_ref)
VALUES (:credentialId, :accountRef)
ON CONFLICT (credential_id) DO NOTHING;
