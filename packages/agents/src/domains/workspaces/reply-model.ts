import type { Api, AssistantMessage, Context, Model, Models } from '@earendil-works/pi-ai'
import { createAgentModels } from '../model-catalog/models.ts'
import { openaiBaseUrl } from '../../env.ts'
import { deadline } from '../../shared/deadline.ts'
import { guardedModels } from '../agent/runtime/guard.ts'
import { usageModels } from '../agent/runtime/usage.ts'
import type { LocalDb } from '../object-storage/db.ts'
import type { WorkspaceActorKind } from './types.ts'
import type { WorkspaceReplyDeps } from './reply-deps.ts'

const MODEL_TIMEOUT_MS = 120_000

function usageActorKind(kind: WorkspaceActorKind): 'user' | 'agent' | 'system' {
  return kind === 'operator' ? 'user' : kind
}

export function replyModels(
  deps: WorkspaceReplyDeps,
  local: LocalDb,
  agentId: string,
  actorKind: WorkspaceActorKind,
  onStorageFailure: () => void,
): Models {
  const base = guardedModels(
    createAgentModels(deps.credentials.store, openaiBaseUrl(deps.env)),
    deps.refusal,
  )
  return guardedModels(
    usageModels(
      base,
      local,
      async () => ({ chargedAgentId: agentId, actorKind: usageActorKind(actorKind) }),
      deps.credentials.scoped,
      onStorageFailure,
      openaiBaseUrl(deps.env),
    ),
    deps.refusal,
  )
}

export async function completeReply(
  models: Models,
  model: Model<Api>,
  context: Context,
  signal: AbortSignal,
  storageFailed: Promise<never>,
  onDelta?: (delta: string) => Promise<void> | void,
): Promise<AssistantMessage> {
  using budget = deadline(MODEL_TIMEOUT_MS, signal)
  const stream = models.streamSimple(model, context, { signal: budget.signal })
  const consume = async (): Promise<AssistantMessage> => {
    for await (const event of stream) {
      if (event.type === 'error') break
      if (event.type === 'text_delta' && !signal.aborted && onDelta !== undefined) {
        await onDelta(event.delta)
      }
    }
    return stream.result()
  }
  return await Promise.race([consume(), storageFailed])
}
