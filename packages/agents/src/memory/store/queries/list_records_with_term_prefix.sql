WITH input AS (
  SELECT
    :own::nullable(text) AS own,
    :scopesJson::text AS scopes_json,
    :termsJson::text AS terms_json,
    :sourceKind::text AS source_kind,
    :sourceId::text AS source_id
), matches AS (
  SELECT mt.record_id AS id
  FROM input
  CROSS JOIN json_each(input.terms_json) AS word
  CROSS JOIN memory_terms AS mt
  INNER JOIN memory_records AS mr ON mr.id = mt.record_id
  -- Appending U+10FFFF (not a word character) gives each prefix an exclusive upper bound.
  WHERE mt.term >= CAST(word.value AS TEXT)
    AND mt.term < CAST(word.value AS TEXT) || char(1114111)
    AND mr.status = 'active'
    AND (input.source_kind = '' OR (mr.source_kind = input.source_kind AND mr.source_agent_id = input.source_id))
    AND mr.scope IN (SELECT CAST(value AS TEXT) FROM json_each(input.scopes_json))
    AND (
      input.own IS NULL
      OR (
        mr.scope = input.own
        AND NOT EXISTS (
          SELECT 1
          FROM memory_records AS required_target
          WHERE required_target.id = mr.overrides
            AND required_target.status = 'active'
            AND required_target.required = 1
            AND required_target.scope != input.own
            AND required_target.scope IN (SELECT CAST(value AS TEXT) FROM json_each(input.scopes_json))
        )
      )
      OR (
        mr.scope != input.own
        AND (
          mr.required = 1
          OR NOT EXISTS (
            SELECT 1
            FROM memory_records AS agent_override
            WHERE agent_override.overrides = mr.id
              AND agent_override.scope = input.own
              AND agent_override.status = 'active'
          )
        )
      )
    )
  GROUP BY mt.record_id
  HAVING COUNT(DISTINCT word.key) = json_array_length(input.terms_json)
  ORDER BY mt.record_id ASC
  LIMIT :limit
)
SELECT
  mr.id,
  mr.scope,
  mr.kind,
  mr.content,
  mr.search_version AS searchVersion,
  mr.status,
  mr.superseded_by AS supersededBy,
  mr.origin,
  mr.source_kind AS sourceKind,
  mr.source_meta_json AS sourceMetaJson,
  mr.source_agent_id AS sourceAgentId,
  mr.source_entry_from AS sourceEntryFrom,
  mr.source_entry_to AS sourceEntryTo,
  mr.run_id AS runId,
  mr.importance,
  mr.pinned,
  mr.overrides,
  mr.required,
  mr.use_count AS useCount,
  mr.last_used_at AS lastUsedAt,
  mr.observed_at AS observedAt,
  mr.created_at AS createdAt,
  mr.updated_at AS updatedAt,
  mr.revision
FROM matches
INNER JOIN memory_records AS mr ON mr.id = matches.id;
