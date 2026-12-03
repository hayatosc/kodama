/**
 * Carries out an approved `create_agent` call: the new agent starts from the current defaults,
 * with the creator's model and credential unless the request names others.
 *
 * @see docs/agents.md — Creating agents from chat
 * @module
 */
import { managementDb } from '../control-plane/db.ts'
import { defaultAgentSettings } from '../control-plane/config.ts'
import { createAgentModels } from '../control-plane/models.ts'
import { createAgent } from '../control-plane/workflows/agents.service.ts'
import type { AgentEnv } from '../env.ts'
import { sha256Hex } from '../lib/hash.ts'
import type { AgentSettings } from '../protocol.ts'
import type { CreateAgentInput } from '../tools/create-agent.ts'
import { CreateAgentSchema, parseInput } from '../validation.ts'

/**
 * Create the agent `input` describes on behalf of `creatorId`, idempotently per tool task.
 *
 * @returns The new registry row as JSON for the model.
 * @throws {@link Error} `credential_required:` when the creator has no credential for the model's
 *   provider; {@link TypeError} when the name, slug, model, or tools are invalid or the slug is taken.
 */
export async function createAgentFromChat(
  env: AgentEnv,
  creatorId: string,
  creator: AgentSettings,
  input: CreateAgentInput,
  taskId: string,
): Promise<string> {
  const model = input.model ?? creator.model
  const credentialId = creator.credentials?.primary[model.provider]
  if (credentialId === undefined)
    throw new Error(
      `credential_required: this agent has no ${model.provider} credential to give the new agent; ask the operator to assign one in Settings or to choose another model`,
    )
  const defaults = defaultAgentSettings(env)
  const request = parseInput(CreateAgentSchema, {
    // A replayed task returns the agent it created instead of creating another.
    requestId: `chat-${(await sha256Hex(`${creatorId}:${taskId}`)).slice(0, 48)}`,
    displayName: input.displayName,
    ...(input.slug === undefined ? {} : { slug: input.slug }),
  })
  const created = await createAgent(
    {
      env,
      db: managementDb(env.MANAGEMENT_DB),
      models: createAgentModels(),
      source: 'system',
      now: Date.now(),
    },
    {
      ...request,
      settings: {
        ...defaults,
        model,
        ...(input.systemPrompt === undefined ? {} : { systemPrompt: input.systemPrompt }),
        ...(input.tools === undefined ? {} : { tools: input.tools }),
        credentials: { primary: { [model.provider]: credentialId } },
      },
    },
    false,
    creatorId,
  )
  return JSON.stringify({
    agentId: created.agentId,
    displayName: created.displayName,
    ...(created.slug === undefined ? {} : { slug: created.slug }),
    status: created.status,
  })
}
