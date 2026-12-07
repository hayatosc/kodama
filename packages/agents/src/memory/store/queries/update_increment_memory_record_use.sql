UPDATE memory_records
SET use_count = use_count + 1, last_used_at = :lastUsedAt
WHERE id IN (SELECT CAST(value AS TEXT) FROM json_each(:idsJson::text));
