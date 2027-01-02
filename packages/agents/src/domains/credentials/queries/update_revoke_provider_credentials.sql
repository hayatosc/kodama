UPDATE credentials
SET status = 'revoked',
    ciphertext = NULL,
    iv = NULL,
    wrapped_dek = NULL,
    wrap_iv = NULL,
    revoked_at = :revokedAt,
    lease_id = NULL,
    lease_expires_at = NULL
WHERE purpose = 'model_provider'
  AND provider = :provider
  AND status != 'revoked';
