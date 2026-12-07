UPDATE memory_records
SET use_count = use_count + 1,
    last_used_at = (
      SELECT MAX(used_at) FROM (SELECT last_used_at AS used_at UNION ALL SELECT :lastUsedAt::int)
    )
WHERE id IN (SELECT CAST(value AS TEXT) FROM json_each(:idsJson::text));
