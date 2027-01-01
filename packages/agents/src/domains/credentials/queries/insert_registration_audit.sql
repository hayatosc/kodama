-- Must immediately follow insert_credential in the same D1 batch.
INSERT INTO audit_log (seq, op_id, at, source, action, target_kind, target_id, detail_json)
SELECT NULL, :opId::text, :at::int, :source::text, 'credential.put', 'system', :credentialId::text, :detailJson::text
WHERE changes() = 1;
