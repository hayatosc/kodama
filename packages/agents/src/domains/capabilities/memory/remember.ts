import { obj, str } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import type { Context } from '@earendil-works/chord/context'
import type { EntryRecord, ToolExecutionApi, ToolRegistration } from '@earendil-works/pi-durable'
import { peerInput } from '../../../protocol/input-provenance.ts'
import { requestRemember } from '../../memory/working/remember.ts'
import type { WorkingMemoryDeps } from '../../memory/working/deps.ts'

export function rememberTool(
  deps: WorkingMemoryDeps,
  mutation: (
    api: ToolExecutionApi,
    context: Context,
  ) => {
    inputs: () => Promise<readonly EntryRecord[] | undefined>
    consumeApproval: (() => void) | undefined
  },
): ToolRegistration {
  return defineTool({
    name: 'remember',
    description:
      'Keep durable facts, standing instructions, decisions with reasons, corrections, or lessons learned in long-term memory. Use task_write for active multi-step task progress; never store guesses, secrets, or one-off requests.',
    parameters: obj(
      {
        content: str({ minLength: 1, maxLength: 2_000 }),
      },
      { open: true },
    ),
    replay: 'safe',
    execute: async ({ content }, api, context) => {
      const execution = mutation(api, context)
      const status = await requestRemember(
        deps,
        String(api.taskId),
        content,
        async () => {
          const inputs = await execution.inputs()
          if (!inputs) throw new Error('Remember requires an active execution')
          const anchor =
            inputs.findLast(peerInput) ??
            inputs.findLast(
              ({ kind }) => kind === 'kodama.operator-message' || kind === 'pi.user',
            ) ??
            inputs.at(-1)
          if (!anchor) throw new Error('Not saved: no user message to attribute it to')
          return anchor.id
        },
        execution.consumeApproval,
      )
      return {
        output: [
          {
            type: 'text',
            text: JSON.stringify({
              status: 'accepted',
              jobId: status.jobId,
              message:
                'Asynchronous request only. Not necessarily searchable yet. Check memory_job_status before relying on persistence.',
            }),
          },
        ],
        details: { jobId: status.jobId },
      }
    },
  })
}
