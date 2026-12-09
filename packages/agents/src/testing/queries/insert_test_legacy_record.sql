-- Old writers do not supply the consolidation marker.
INSERT INTO memory_records (
  id, scope, kind, content, search_version, origin, source_agent_id, run_id,
  observed_at, created_at, updated_at
) VALUES (
  :id, :scope, 'event', 'Legacy change', :searchVersion, 'extraction', :agentId, 'legacy',
  0, 0, :updatedAt
);
