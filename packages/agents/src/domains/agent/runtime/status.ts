import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import { obj, opt, str } from '@earendil-works/pi-schema'
import { recentChatSteps } from '../../object-storage/chat.ts'
import { getDeferredCall, pendingApprovalPage } from '../../object-storage/approvals.ts'
import { runtimeVersion } from './chat-archive.ts'
import { workingExtensionTools } from './tool-permissions.ts'
import { toolRefusal, type ReadToolSettings } from './guard.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import type { AgentEnv } from '../../../env.ts'
import type { DeferredCallView } from '../../../protocol.ts'
import { REMEMBER_LIMIT_PER_TURN } from '../../memory/working/remember.ts'
import { webLimits } from '../../capabilities/web/state.ts'

interface StatusDeps {
  local: () => Promise<LocalDb>
  settings: ReadToolSettings
  now?: () => number
}

function summary({
  approvalId,
  toolName,
  state,
  createdAt,
  expiresAt,
  decidedAt,
}: Pick<DeferredCallView, 'approvalId' | 'toolName' | 'state' | 'createdAt' | 'expiresAt'> & {
  decidedAt?: number | null
}) {
  return { approvalId, toolName, state, createdAt, expiresAt, decidedAt: decidedAt ?? undefined }
}

function result(value: unknown) {
  return { output: [{ type: 'text' as const, text: JSON.stringify(value) }] }
}

export function statusTools(env: AgentEnv, deps: StatusDeps): ToolRegistration[] {
  const now = deps.now ?? Date.now
  return [
    defineTool({
      name: 'runtime_info',
      description:
        'Inspect the running Worker build, applied configuration version, enabled tools and limits for this agent. Enabled tools can still require approval.',
      replay: 'safe',
      parameters: obj({}, { open: true }),
      execute: async () => {
        const db = await deps.local()
        const settings = await deps.settings()
        const names = [...(settings?.tools ?? []), ...workingExtensionTools]
        return result({
          ...runtimeVersion(db, env),
          enabledTools: names.filter((name) => !toolRefusal(settings, name, 'working')),
          limits: { web: webLimits, rememberPerTurn: REMEMBER_LIMIT_PER_TURN },
        })
      },
    }),
    defineTool({
      name: 'get_usage',
      description:
        'Summarize reported input and output tokens for this agent’s model calls in the recent execution journal. Not billing, account quota or lifetime usage.',
      replay: 'safe',
      parameters: obj({}, { open: true }),
      execute: async () => {
        const events = recentChatSteps(await deps.local())
        const calls = events.filter((event) => event.message === 'chat.model.finished')
        return result({
          since: events[0]?.at,
          modelCalls: calls.length,
          inputTokens: calls.reduce((sum, call) => sum + call.inputTokens, 0),
          outputTokens: calls.reduce((sum, call) => sum + call.outputTokens, 0),
        })
      },
    }),
    defineTool({
      name: 'list_approvals',
      description:
        'List this agent’s pending operator approvals without arguments or notes. Pass nextCursor as cursor for the next page.',
      replay: 'safe',
      parameters: obj(
        {
          cursor: opt(str({ minLength: 1, maxLength: 100 })),
        },
        { open: true },
      ),
      execute: async ({ cursor }) => {
        const page = pendingApprovalPage(await deps.local(), now(), cursor ?? '', 20)
        return result({ calls: page.calls.map(summary), nextCursor: page.nextCursor })
      },
    }),
    defineTool({
      name: 'approval_status',
      description:
        'Read a retained approval decision for this agent. Approved means permission to retry; consumed means permission was used, not proof of success. Check the affected resource separately.',
      replay: 'safe',
      parameters: obj({ approvalId: str({ minLength: 1, maxLength: 100 }) }, { open: true }),
      execute: async ({ approvalId }) => {
        const row = getDeferredCall(await deps.local(), approvalId, now())
        return result(row ? summary(row) : { state: 'not_found' })
      },
    }),
  ]
}
