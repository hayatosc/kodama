import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { Models } from '@earendil-works/pi-ai'
import type { ObserveCredential } from '../../credentials/store.service.ts'
import { createAgentModels } from '../../control-plane/models.ts'
import type { LocalDb } from '../local-db/local.ts'
import { startUsage, finishUsage, selectUsageCredential } from '../local-db/usage.repository.ts'
import type { UsageAttribution } from '../local-db/usage.repository.ts'

export const USAGE_CONTEXT_KEY = 'kodama:usage-context'

export function usageModels(
  models: Models,
  local: LocalDb,
  attribution: () => Promise<UsageAttribution>,
  scoped: (observe: ObserveCredential) => CredentialStore,
  fatal: () => never,
  openaiBaseUrl?: string,
): Models {
  const recorded: Models = Object.create(models)
  recorded.streamSimple = (model, context, options) => {
    const output = createAssistantMessageEventStream()
    void (async () => {
      const seq = startUsage(local, await attribution(), model)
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
      output.end(message)
    })().catch(fatal)
    return output
  }
  return recorded
}
