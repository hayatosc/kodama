INSERT INTO consistency_cursors (check_name, cursor)
VALUES (:checkName, :cursor)
ON CONFLICT (check_name) DO NOTHING;
