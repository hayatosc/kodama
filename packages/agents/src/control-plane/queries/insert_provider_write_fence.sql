WITH input AS (SELECT :creator::nullable(text) AS creator, :creatorVersion::nullable(integer) AS creatorVersion)
INSERT INTO agent_write_fences (operation_id, admitted)
SELECT :operationId, EXISTS (
  SELECT 1 FROM credentials
  WHERE purpose = 'model_provider' AND provider = :provider AND status = 'active'
) AND (
  input.creator IS NULL OR EXISTS (
    SELECT 1 FROM agents
    WHERE agent_id = input.creator AND (input.creatorVersion IS NULL OR current_version = input.creatorVersion) AND kind = 'working' AND status IN ('provisioning', 'active')
  )
)
FROM input;
