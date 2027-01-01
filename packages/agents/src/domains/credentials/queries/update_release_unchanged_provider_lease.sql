UPDATE credentials
SET lease_id = NULL, lease_expires_at = NULL
WHERE credential_id = :credentialId AND purpose = 'model_provider'
  AND provider = :provider AND status = 'active' AND revision = :revision
  AND lease_id = :leaseId AND lease_expires_at > :now;
