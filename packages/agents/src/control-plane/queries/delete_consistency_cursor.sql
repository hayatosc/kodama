DELETE FROM consistency_cursors
WHERE check_name = :checkName AND cursor = :expected;
