INSERT INTO shared_source_fence (eligible)
SELECT 0 WHERE EXISTS (
  SELECT 1 FROM json_each(:sourcesJson::text) AS source
  WHERE NOT EXISTS (
    SELECT 1 FROM memory_records AS r
    WHERE r.id = json_extract(source.value, '$.id') AND r.status = 'active'
      AND r.scope = json_extract(source.value, '$.scope')
      AND r.required = json_extract(source.value, '$.required')
  )
);
