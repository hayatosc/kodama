SELECT work_id AS workId, request_id AS requestId, action, payload_hash AS payloadHash, result_json AS resultJson
FROM work_operations WHERE work_id = :workId AND request_id = :requestId;
