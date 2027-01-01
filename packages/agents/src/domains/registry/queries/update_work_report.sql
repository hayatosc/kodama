UPDATE works SET
  report_state = :reportState,
  report_text = :reportText,
  report_message_id = :reportMessageId,
  report_error = :reportError,
  status = CASE WHEN :complete = 1 THEN 'completed' ELSE status END,
  revision = revision + 1,
  updated_at = :updatedAt
WHERE work_id = :workId AND revision = :expectedRevision;
