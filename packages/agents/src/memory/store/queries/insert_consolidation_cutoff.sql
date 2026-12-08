INSERT INTO consolidation_cutoff (id, before_at) VALUES (1, :before)
ON CONFLICT (id) DO UPDATE SET before_at = MAX(before_at, excluded.before_at);
