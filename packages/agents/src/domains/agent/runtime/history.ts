import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ROOT_CONVERSATION_ID, type EntryId, type Harness } from '@earendil-works/pi-durable'
import type { HistoryPage } from '../../../protocol.ts'

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value >= 0
}

export async function historyBefore(
  harness: Harness,
  { before, limit }: { before: number; limit: number },
): Promise<HistoryPage> {
  const newest = before - 1
  if (!isEntryId(newest)) throw new TypeError('before must be an entry ID')
  return harness.commit(async (tx) => {
    const oldest = (await tx.latestHeadMarker(ROOT_CONVERSATION_ID))?.head
    if (oldest !== undefined && newest < oldest) return { entries: [] }
    const page = await tx.scanEntries(
      {
        conversationId: ROOT_CONVERSATION_ID,
        maxEntryId: newest,
        ...(oldest === undefined ? {} : { minEntryId: oldest }),
      },
      limit,
    )
    const entries = page.items.toReversed()
    return page.next === undefined ? { entries } : { entries, earlier: true }
  }, BACKGROUND_CONTEXT)
}
