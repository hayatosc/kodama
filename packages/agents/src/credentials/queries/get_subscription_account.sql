SELECT
  client_id AS clientId,
  account_ref AS accountRef
FROM subscription_accounts
WHERE credential_id = :credentialId;
