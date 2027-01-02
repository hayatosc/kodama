SELECT DISTINCT scope
FROM memory_records
WHERE COALESCE(consolidation_at, updated_at) >= :since::int
  AND COALESCE(consolidation_at, updated_at) < :before::int
  AND scope > :after
ORDER BY scope ASC
LIMIT :limit;
