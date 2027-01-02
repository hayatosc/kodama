DELETE FROM revision_claims
WHERE rowid IN (
  SELECT rowid FROM revision_claims
  WHERE claimed_at < :before
  ORDER BY claimed_at
  LIMIT :limit
);
