import { arr, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import { AVATAR_ACCESSORIES, AVATAR_COLORS, AVATAR_PLUMAGES, type AvatarChoice } from '../avatar.ts'
import type { AgentPermissions, SessionMode } from '../protocol.ts'
import type { Schedule } from '../agent/scheduling/schedule-spec.ts'
import { scheduleParameter } from './schedule-parameter.ts'

export const MAX_INITIAL_RESERVATIONS = 5

export interface CreateAgentInput {
  displayName: string
  systemPrompt?: string
  avatar?: AvatarChoice
  model?: { provider: string; modelId: string }
  permissions?: AgentPermissions
  reservations?: { schedule: Schedule; instruction: string; sessionMode?: SessionMode }[]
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
      "Create a new working agent when the operator asks for one. When they ask for several, call this for all of them in the same turn, so that all are made or approved at once. Fill in what the operator asked for: a display name, and the new agent's instructions as systemPrompt. When the new agent should do something at set times, pass reservations here: they are the new agent's own, while schedule_task reserves work only for you. Tell the user each nextRun in the result (the same date, weekday and time in the usual form of their language, without seconds or the UTC offset) and any reservation that failed. Leave model out unless the operator named one; the new agent then uses your model. Propose permissions for its role: standard (default, all capabilities with confirmation for important actions), ask (confirm each capability call), or web (web search and reading only, plus built-in basics). Choose an avatar, a small bird, that suits its role and personality: for example mortarboard for research or teaching, beret for writing or design, bowTie for a secretary, headphones for support or focused work, strawHat for travel or the outdoors, leaf for health or nature. Vary color and plumage so agents are easy to tell apart. It is made at once when the operator’s own message asks for an agent, and the host asks for approval otherwise, where the operator can change permissions and avatar; do not announce that in chat. After it is made at once, tell the user in a sentence what the new agent does and what it will not do, so that they can correct it.",
    replay: 'safe',
    parameters: obj({
      displayName: str({ minLength: 1, maxLength: 100, pattern: '\\S' }),
      systemPrompt: opt(str({ minLength: 1, maxLength: 32768 })),
      avatar: opt(
        obj({
          color: opt(oneOf([...AVATAR_COLORS])),
          plumage: opt(oneOf([...AVATAR_PLUMAGES])),
          accessory: opt(oneOf([...AVATAR_ACCESSORIES])),
        }),
      ),
      model: opt(
        obj({
          provider: str({ minLength: 1, maxLength: 64 }),
          modelId: str({ minLength: 1, maxLength: 128 }),
        }),
      ),
      permissions: opt(oneOf(['standard', 'ask', 'web'])),
      reservations: opt(
        arr(
          obj({
            schedule: scheduleParameter,
            instruction: str({
              minLength: 1,
              maxLength: 16000,
              description:
                'What the new agent does in each run, without when it runs. The user reads it as the name of the reservation.',
            }),
            sessionMode: opt(oneOf(['new', 'resume'])),
          }),
          { maxItems: MAX_INITIAL_RESERVATIONS },
        ),
      ),
    }),
    execute: async (args, api, context) => {
      if (!call) throw new Error('create_agent_unavailable')
      return { output: [{ type: 'text' as const, text: await call(args, api, context) }] }
    },
  })
}
