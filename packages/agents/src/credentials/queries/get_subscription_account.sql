SELECT account_ref AS accountRef
FROM subscription_accounts
WHERE credential_id = :credentialId;
