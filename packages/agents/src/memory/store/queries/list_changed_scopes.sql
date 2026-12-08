SELECT DISTINCT scope
FROM memory_records
WHERE updated_at >= :since AND updated_at < :before AND scope > :after
ORDER BY scope ASC
LIMIT :limit;
