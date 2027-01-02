SELECT status
FROM credentials
WHERE purpose = 'model_provider'
  AND provider = :provider
  AND status != 'revoked'
LIMIT 1;
