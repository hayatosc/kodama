UPDATE works
SET submission_id = :submissionId, revision = revision + 1, updated_at = :updatedAt
WHERE work_id = :workId
  AND revision = :expectedRevision
  AND status = 'running'
  AND submission_id IS NULL;
