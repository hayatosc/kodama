import { arr, bool, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { ToolExecutionApi } from '@earendil-works/pi-durable'
import { choicesParameter } from './choices-parameter.ts'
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

export function createOutboxTool(send?: OutboxSend, questionOnly = false) {
  return defineTool({
    name: 'send_outbox',
    description: questionOnly
      ? 'Ask the operator a multiple-choice question in this work thread. choices is required; ordinary alerts and deliverable summaries are not supported in work threads and are rejected before any receipt is written. This waits for the operator to select one or more answers; set pickOne: true when the choices exclude each other, such as either A or B. Do not include urgency or attachments. An answer does not authorize mutations.'
      : 'Send an explicit alert or deliverable summary to the operator inbox. The operator reads the text in this chat as your message, so write nothing after it that says the same. Only call when there is something actionable or requested to report; otherwise finish the run silently without calling this tool. To ask a multiple-choice question in chat, include choices (short label and explanation in detail) and the question as summary. This waits for the operator to select one or more answers instead of dispatching an alert; set pickOne: true when the choices exclude each other, such as either A or B. Do not include urgency or attachments. Attach saved files the operator should receive with artifactIds; they appear as downloads under the report. An answer does not authorize mutations. Consecutive normal alerts within 60 seconds are paced and coalesced; use urgency: "immediate" only for time-critical alerts.',
    replay: 'safe',
    parameters: questionOnly
      ? obj(
          {
            summary: str({ minLength: 1, maxLength: 2048 }),
            choices: choicesParameter,
            pickOne: opt(bool()),
            details: opt(str({ minLength: 1, maxLength: 16384 })),
          },
          { open: true },
        )
      : obj(
          {
            summary: str({ minLength: 1, maxLength: 2048 }),
            choices: opt(choicesParameter),
            pickOne: opt(bool()),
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
