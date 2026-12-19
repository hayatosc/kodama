import { arr, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'

export interface OutboxCall {
  summary: string
  details?: string
  artifactIds?: string[]
  urgency?: 'normal' | 'immediate'
}

export type OutboxSend = (
  call: OutboxCall,
  api: ToolExecutionApi,
  context: Context,
) => Promise<string>

export function createOutboxTool(send?: OutboxSend) {
  return defineTool({
    name: 'send_outbox',
    description:
      'Send an explicit alert or deliverable summary to the operator inbox. Only call when there is something actionable or requested to report; otherwise finish the run silently without calling this tool. Consecutive normal alerts within 60 seconds are paced and coalesced; use urgency: "immediate" only for time-critical alerts.',
    replay: 'safe',
    parameters: obj(
      {
        summary: str({ minLength: 1, maxLength: 2048 }),
        details: opt(str({ minLength: 1, maxLength: 16384 })),
        artifactIds: opt(arr(str({ minLength: 1, maxLength: 128 }), { maxItems: 16 })),
        urgency: opt(oneOf(['normal', 'immediate'])),
      },
      { open: true },
    ),
    execute: async (args, api, context) => {
      if (!send) throw new Error('Outbox is unavailable in this runtime')
      return { output: [{ type: 'text' as const, text: await send(args, api, context) }] }
    },
  })
}
