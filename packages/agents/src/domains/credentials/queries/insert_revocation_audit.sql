-- Must immediately follow update_revoke_credential in the same D1 batch.
INSERT INTO audit_log (seq, op_id, at, source, action, target_kind, target_id, detail_json)
SELECT NULL, 'credential.revoke:' || credential_id, :at::int, :source::text,
       'credential.revoke', 'system', credential_id,
       json_object('kind', kind, 'provider', provider, 'fingerprint', fingerprint)
FROM credentials
WHERE credential_id = :credentialId AND changes() = 1;
