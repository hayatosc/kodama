/** Bounded, fair daily usage ingestion service across all registry objects. @module */
import { safeFailure } from '../../lib/errors.ts'
import { listAgentsAfterCursor, listAgentsWrap } from '../registry.repository.ts'
import { agentRow } from '../registry.service.ts'
import { findSettingJson, upsertSetting } from '../settings.repository.ts'
import { ingestUsage, usageCheckpoint } from '../usage.service.ts'
import type { ManagementCall } from './agents.service.ts'

/**
 * Ingest up to `pages` pages of one object's finished invocations into the daily totals.
 *
 * @returns `drained` when the object has no more usage to ingest, `more` while more remains, and
 * `held` when an unfinished invocation holds the rest back.
 */
export async function drainUsage(
  call: ManagementCall,
  source: { agentId: string; objectName: string },
  pages: number,
): Promise<'drained' | 'more' | 'held'> {
  const object = call.env.AGENTS.getByName(source.objectName)
  for (let pageNumber = 0; pageNumber < pages; pageNumber++) {
    const before = (await usageCheckpoint(call.db, source.agentId))?.lastSeq ?? 0
    await object.acknowledgeUsage(before)
    using page = await object.usageSince(before, 20)
    await ingestUsage(call.db, source.agentId, before, page, call.now)
    const committed = await usageCheckpoint(call.db, source.agentId)
    await object.acknowledgeUsage(committed?.lastSeq ?? before)
    if (!page.more) return 'drained'
    // An unfinished invocation holds the prefix back; try again on a later sweep.
    if (page.through === before) return 'held'
  }
  return 'more'
}

/** Drain a small prefix per source, persisting sweep continuation even when a source fails. */
export async function aggregateUsage(call: ManagementCall): Promise<void> {
  const rawCursor = await findSettingJson(call.db, 'usage_sweep_cursor')
  const cursor: unknown = rawCursor !== undefined ? JSON.parse(rawCursor) : ''
  if (typeof cursor !== 'string') throw new Error('Invalid usage sweep cursor')
  const after = await listAgentsAfterCursor(call.db, cursor, 20)
  const wrapped =
    after.length < 20 && cursor !== ''
      ? await listAgentsWrap(call.db, cursor, 20 - after.length)
      : []
  const rows = [...after, ...wrapped]
  for (const listed of rows) {
    try {
      // Read again: the purge may have reached the object since the page was listed, and
      // reaching an object it removed would recreate its storage. The purge drains it itself.
      const source = await agentRow(call.db, listed.agentId)
      if (
        source.status === 'deleted' ||
        source.purgeState === 'object' ||
        source.purgeState === 'done'
      )
        continue
      await drainUsage(call, source, 5)
    } catch (error) {
      console.error('Usage aggregation failed', listed.agentId, safeFailure(error))
    }
  }
  const last = rows.at(-1)
  if (last) {
    await upsertSetting(call.db, 'usage_sweep_cursor', JSON.stringify(last.agentId))
  }
}
