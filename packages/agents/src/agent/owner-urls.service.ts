/** Recover URL grants from the original owner input, never from a receipt replay. @module */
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

/** Called under the admission queue, only after ruling out a receipt (including any inbox alias). */
export async function submitOwnerInput(
  ctx: DurableObjectState,
  harness: Harness,
  draft: InputSubmissionDraft,
  submit: () => Promise<Submission>,
): Promise<Submission> {
  if (draft.entry?.kind !== 'kodama.operator-message' || typeof draft.content !== 'string')
    return submit()
  const urls = urlsInText(draft.content)
  if (urls.length === 0) return submit()
  if (draft.requestId === undefined) throw new Error('Missing owner URL request ID')
  // Preserve the original links even if Pi later withdraws the queued text. Only this new
  // submission can create its receipt until reconciliation finishes (including on reopen).
  ctx.storage.kv.put(PENDING, { requestId: draft.requestId, urls } satisfies OwnerUrlIntent)
  try {
    return await submit()
  } finally {
    await reconcileOwnerUrls(ctx.storage, harness).catch((error: unknown) => {
      // Reset before another admission can replace the intent or a web tool can miss the grant.
      ctx.abort('Owner URL storage failed')
      throw error
    })
  }
}

/** Finish an interrupted grant before accepting more work, or discard a never-admitted intent. */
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
