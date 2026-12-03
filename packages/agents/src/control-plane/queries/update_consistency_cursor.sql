UPDATE consistency_cursors
SET cursor = :cursor
WHERE check_name = :checkName AND cursor = :expected;
