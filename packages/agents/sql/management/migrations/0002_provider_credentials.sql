-- An agent names only its model's provider, and each provider has one credential that every agent
-- using that provider shares. Of the credentials a provider already has, the newest usable one
-- stays (an active one before one that needs signing in again) and the rest are revoked.
UPDATE credentials
SET status = 'revoked',
    ciphertext = NULL,
    iv = NULL,
    wrapped_dek = NULL,
    wrap_iv = NULL,
    revoked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
    lease_id = NULL,
    lease_expires_at = NULL
WHERE purpose = 'model_provider'
  AND status != 'revoked'
  AND EXISTS (
    SELECT 1
    FROM credentials AS kept
    WHERE kept.purpose = 'model_provider'
      AND kept.status != 'revoked'
      AND kept.provider = credentials.provider
      AND kept.credential_id != credentials.credential_id
      AND (
        (kept.status = 'active') > (credentials.status = 'active')
        OR (
          (kept.status = 'active') = (credentials.status = 'active')
          AND (kept.created_at, kept.credential_id) > (credentials.created_at, credentials.credential_id)
        )
      )
  );

CREATE UNIQUE INDEX credentials_one_per_provider ON credentials (provider)
WHERE purpose = 'model_provider' AND status != 'revoked';

UPDATE agent_config_versions
SET settings_json = json_remove(settings_json, '$.credentials')
WHERE json_type(settings_json, '$.credentials') IS NOT NULL;

DELETE FROM credential_grants
WHERE credential_id IN (SELECT credential_id FROM credentials WHERE purpose = 'model_provider');

DROP INDEX agent_credential_refs_by_credential;
DROP TABLE agent_credential_refs;
