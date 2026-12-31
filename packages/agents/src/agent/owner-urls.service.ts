import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { Harness, InputSubmissionDraft, Submission } from '@earendil-works/pi-durable'
import { urlsInText } from '../tools/web/url.ts'
import { grantUrls } from './local-db/external-data.repository.ts'
import type { LocalDb } from './local-db/local.ts'

const PENDING = 'kodama:pending-owner-urls'

interface OwnerUrlIntent {
  requestId: string
  urls: string[]
}

export async function submitOwnerInput(
  ctx: DurableObjectState,
  harness: Harness,
  draft: InputSubmissionDraft,
  submit: () => Promise<Submission>,
  ownerWords: (content: string, data: unknown) => string = (content) => content,
): Promise<Submission> {
  if (draft.entry?.kind !== 'kodama.operator-message' || typeof draft.content !== 'string')
    return submit()
  const urls = urlsInText(ownerWords(draft.content, draft.entry.data))
  if (urls.length === 0) return submit()
  if (draft.requestId === undefined) throw new Error('Missing owner URL request ID')
  ctx.storage.kv.put(PENDING, { requestId: draft.requestId, urls } satisfies OwnerUrlIntent)
  try {
    return await submit()
  } finally {
    await reconcileOwnerUrls(ctx.storage, harness).catch((error: unknown) => {
      ctx.abort('Owner URL storage failed')
      throw error
    })
  }
}

export async function reconcileOwnerUrls(local: LocalDb, harness: Harness): Promise<void> {
  const pending = local.kv.get<OwnerUrlIntent>(PENDING)
  if (!pending) return
  const receipt = await harness.commit(
    (tx) => tx.submissionByRequest(ROOT_CONVERSATION_ID, pending.requestId),
    BACKGROUND_CONTEXT,
  )
  local.transactionSync(() => {
    if (receipt?.type === 'input')
      grantUrls(local, String(ROOT_CONVERSATION_ID), 'owner', pending.urls)
    local.kv.delete(PENDING)
  })
}
