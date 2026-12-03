/**
 * Model-facing `create_agent`: the operator asks an agent in chat to create another agent, and
 * approves the exact request on the approval card before it runs.
 *
 * @see docs/agents.md — Creating agents from chat
 * @module
 */
import { Type } from '@earendil-works/pi-ai'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'

/** Validated arguments passed to `create_agent`. */
export interface CreateAgentInput {
  displayName: string
  slug?: string
  systemPrompt?: string
  model?: { provider: string; modelId: string }
  tools?: string[]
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
      "Create a new working agent when the operator asks for one. Fill in what the operator asked for: a display name, an optional slug, and the new agent's instructions as systemPrompt. Leave model and tools out unless the operator named them; the new agent then uses your model with your credential and the default tools. The operator approves each request before it runs; after a deferred result, tell the operator and wait.",
    replay: 'safe',
    parameters: Type.Object(
      {
        displayName: Type.String({ minLength: 1, maxLength: 100 }),
        slug: Type.Optional(Type.String({ minLength: 1, maxLength: 48 })),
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
        tools: Type.Optional(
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
