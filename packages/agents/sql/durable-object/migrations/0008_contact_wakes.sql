CREATE INDEX kodama_contact_requests_actionable
  ON kodama_contact_requests (retry_at, id)
  WHERE state IN ('dispatching', 'submitted') OR retry_at > 0;

DROP INDEX kodama_contact_requests_expiry;
CREATE INDEX kodama_contact_requests_expiry
  ON kodama_contact_requests (expires_at)
  WHERE retry_at = 0 AND result IS NOT NULL;

DROP INDEX kodama_contact_receipts_expiry;
CREATE INDEX kodama_contact_receipts_expiry
  ON kodama_contact_receipts (expires_at)
  WHERE result IS NOT NULL;
