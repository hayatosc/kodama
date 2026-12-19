import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai'
import type { ObserveCredential } from '../../credentials/store.service.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import type { LocalDb } from '../local-db/local.ts'
import type { SubmissionId } from '@earendil-works/pi-durable'
import type { RecordChat } from '../local-db/chat.repository.ts'
import { startUsage, finishUsage, selectUsageCredential } from '../local-db/usage.repository.ts'
import type { UsageAttribution } from '../local-db/usage.repository.ts'

export const USAGE_CONTEXT_KEY = 'kodama:usage-context'

export function usageModels(
  models: Models,
  local: LocalDb,
  attribution: () => Promise<UsageAttribution & { submissionIds?: readonly SubmissionId[] }>,
  scoped: (observe: ObserveCredential) => CredentialStore,
  fatal: () => never,
  openaiBaseUrl?: string,
  recordChat?: RecordChat,
): Models {
  const recorded: Models = Object.create(models)
  recorded.streamSimple = (model, context, options) => {
    const output = createAssistantMessageEventStream()
    void (async () => {
      const source = await attribution()
      const seq = startUsage(local, source, model)
      const startedAt = Date.now()
      const trace = { usageSeq: seq, provider: model.provider, model: model.id }
      const { submissionIds, chargedAgentId: agentId } = source
      const started = { message: 'chat.model.started', ...trace } as const
      recordChat?.(submissionIds ?? [], started, { role: 'context', context })
      if (submissionIds) console.info({ ...started, agentId, submissionIds })
      const credentials = scoped((selection) => {
        try {
          selectUsageCredential(local, seq, selection)
        } catch {
          fatal()
        }
      })
      const input = createAgentModels(credentials, openaiBaseUrl).streamSimple(
        model,
        context,
        options,
      )
      for await (const event of input) {
        if (event.type === 'done' || event.type === 'error') {
          finishUsage(local, seq, event.type === 'done' ? event.message : event.error)
        }
        output.push(event)
      }
      const message = await input.result()
      finishUsage(local, seq, message)
      if (recordChat || submissionIds) {
        const toolCalls = message.content.filter((part) => part.type === 'toolCall')
        const step = {
          message: 'chat.model.finished',
          ...trace,
          durationMs: Date.now() - startedAt,
          stopReason: message.stopReason,
          inputTokens: message.usage.input,
          outputTokens: message.usage.output,
          toolCalls: toolCalls.length,
        } as const
        const text = message.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('\n')
        recordChat?.(submissionIds ?? [], step, { role: 'assistant', text, toolCalls })
        if (submissionIds) console.info({ ...step, agentId, submissionIds })
      }
      output.end(message)
    })().catch(fatal)
    return output
  }
  return recorded
}
