import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { AssistantMessage, Context, Models } from '@earendil-works/pi-ai'
import { errorText } from '../../lib/errors.ts'
import type { ObserveCredential } from '../../credentials/store.service.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import type { LocalDb } from '../local-db/local.ts'
import type { SubmissionId } from '@earendil-works/pi-durable'
import type { RecordChat } from '../local-db/chat.repository.ts'
import { startUsage, finishUsage, selectUsageCredential } from '../local-db/usage.repository.ts'
import type { UsageAttribution } from '../local-db/usage.repository.ts'

export const USAGE_CONTEXT_KEY = 'kodama:usage-context'

function isAbortFailure(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    if (error.name === 'AbortError') return true
  }
  return error instanceof Error && /abort/i.test(error.message)
}

function failureMessage(
  model: { api: AssistantMessage['api']; provider: string; id: string },
  aborted: boolean,
  reason: string,
): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: aborted ? 'aborted' : 'error',
    errorMessage: reason,
    timestamp: Date.now(),
  }
}

export function usageModels(
  models: Models,
  local: LocalDb,
  attribution: () => Promise<UsageAttribution & { submissionIds?: readonly SubmissionId[] }>,
  scoped: (observe: ObserveCredential) => CredentialStore,
  fatal: () => never,
  openaiBaseUrl?: string,
  recordChat?: RecordChat,
  guard?: (context: Context) => Promise<void>,
): Models {
  const recorded: Models = Object.create(models)
  recorded.streamSimple = (model, context, options) => {
    const output = createAssistantMessageEventStream()
    void (async () => {
      const source = await attribution()
      try {
        await guard?.(context)
      } catch (error) {
        const message = failureMessage(model, false, errorText(error))
        output.push({ type: 'error', reason: 'error', error: message })
        output.end(message)
        return
      }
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
      let message: AssistantMessage | undefined
      let providerFailure: unknown
      let streamFailed = false
      const iterator = input[Symbol.asyncIterator]()
      for (;;) {
        let next: IteratorResult<
          Awaited<ReturnType<typeof iterator.next>> extends IteratorResult<infer T> ? T : never
        >
        try {
          next = await iterator.next()
        } catch (error) {
          providerFailure = error
          streamFailed = true
          break
        }
        if (next.done) break
        const event = next.value
        if (event.type === 'done' || event.type === 'error') {
          finishUsage(local, seq, event.type === 'done' ? event.message : event.error)
        }
        output.push(event)
      }
      if (!streamFailed) {
        try {
          message = await input.result()
        } catch (error) {
          providerFailure = error
          streamFailed = true
        }
      }
      if (streamFailed) {
        const aborted = options?.signal?.aborted === true || isAbortFailure(providerFailure)
        message = failureMessage(model, aborted, errorText(providerFailure))
        finishUsage(local, seq, message)
        output.push({ type: 'error', reason: aborted ? 'aborted' : 'error', error: message })
      } else if (message !== undefined) {
        finishUsage(local, seq, message)
      }
      if (message === undefined) throw new Error('Missing assistant message')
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
