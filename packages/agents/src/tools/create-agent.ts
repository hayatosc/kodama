import { arr, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { AgentPermissions } from '../protocol.ts'

export interface CreateAgentInput {
  displayName: string
  slug?: string
  systemPrompt?: string
  model?: { provider: string; modelId: string }
  permissions?: AgentPermissions
  extraTools?: string[]
}

export type CreateAgentCall = (
  input: CreateAgentInput,
  api: ToolExecutionApi,
  context: Context,
) => Promise<string>

export function createCreateAgentTool(call?: CreateAgentCall) {
  return defineTool({
    name: 'create_agent',
    description:
      "Create a new working agent when the operator asks for one. Fill in what the operator asked for: a display name, an optional slug, and the new agent's instructions as systemPrompt. Leave model out unless the operator named one; the new agent then uses your model. Propose permissions for its role: standard (default, all capabilities with confirmation for important actions), ask (confirm each capability call), or web (web search and reading only, plus built-in basics). The operator can change this on approval. The host displays pending approvals; do not announce them in chat.",
    replay: 'safe',
    parameters: obj({
      displayName: str({ minLength: 1, maxLength: 100, pattern: '\\S' }),
      slug: opt(str({ pattern: '^[a-z0-9-]{1,48}$' })),
      systemPrompt: opt(str({ minLength: 1, maxLength: 32768 })),
      model: opt(
        obj({
          provider: str({ minLength: 1, maxLength: 64 }),
          modelId: str({ minLength: 1, maxLength: 128 }),
        }),
      ),
      permissions: opt(oneOf(['standard', 'ask', 'web'])),
      extraTools: opt(arr(str({ minLength: 1, maxLength: 64 }), { maxItems: 32 })),
    }),
    execute: async (args, api, context) => {
      if (!call) throw new Error('create_agent_unavailable')
      return { output: [{ type: 'text' as const, text: await call(args, api, context) }] }
    },
  })
}
