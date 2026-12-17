/**
 * Model-facing `create_agent`: the operator asks an agent in chat to create another agent, and
 * approves the exact request on the approval card before it runs.
 *
 * @see docs/agents.md — Creating agents from chat
 * @module
 */
import { Type } from 'typebox'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { AgentPermissions } from '../protocol.ts'

/** Validated arguments passed to `create_agent`. */
export interface CreateAgentInput {
  displayName: string
  slug?: string
  systemPrompt?: string
  model?: { provider: string; modelId: string }
  permissions?: AgentPermissions
  /** Accepted for older calls only; it cannot extend a permission preset. */
  extraTools?: string[]
}

/** Agent-bound creation supplied at harness construction; returns the new registry row as JSON. */
export type CreateAgentCall = (
  input: CreateAgentInput,
  api: ToolExecutionApi,
  context: Context,
) => Promise<string>

/** Define `create_agent`; without a bound call it reports that creation is unavailable here. */
export function createCreateAgentTool(call?: CreateAgentCall) {
  return defineTool({
    name: 'create_agent',
    description:
      "Create a new working agent when the operator asks for one. Fill in what the operator asked for: a display name, an optional slug, and the new agent's instructions as systemPrompt. Leave model out unless the operator named one; the new agent then uses your model. Propose permissions for its role: standard (default, all capabilities with confirmation for important actions), ask (confirm each capability call), or web (web search and reading only, plus built-in basics). The operator can change this on approval. After a deferred result, tell the operator and wait.",
    replay: 'safe',
    parameters: Type.Object(
      {
        displayName: Type.String({ minLength: 1, maxLength: 100, pattern: '\\S' }),
        slug: Type.Optional(Type.String({ pattern: '^[a-z0-9-]{1,48}$' })),
        systemPrompt: Type.Optional(Type.String({ minLength: 1, maxLength: 32768 })),
        model: Type.Optional(
          Type.Object(
            {
              provider: Type.String({ minLength: 1, maxLength: 64 }),
              modelId: Type.String({ minLength: 1, maxLength: 128 }),
            },
            { additionalProperties: false },
          ),
        ),
        permissions: Type.Optional(
          Type.Union([Type.Literal('standard'), Type.Literal('ask'), Type.Literal('web')]),
        ),
        extraTools: Type.Optional(
          Type.Array(Type.String({ minLength: 1, maxLength: 64 }), { maxItems: 32 }),
        ),
      },
      { additionalProperties: false },
    ),
    execute: async (args, api, context) => {
      if (!call) throw new Error('create_agent_unavailable')
      return { output: [{ type: 'text' as const, text: await call(args, api, context) }] }
    },
  })
}
