UPDATE works SET status = :status, submission_id = COALESCE(:submissionId::nullable(integer), submission_id), error = :error, revision = revision + 1, updated_at = :updatedAt
WHERE work_id = :workId AND revision = :expectedRevision
  AND (status NOT IN ('completed', 'failed', 'cancelled') OR (status = 'failed' AND :status = 'running'));
