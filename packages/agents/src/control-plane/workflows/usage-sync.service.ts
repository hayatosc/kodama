import { safeFailure } from '../../lib/errors.ts'
import { listAgentsAfterCursor, listAgentsWrap } from '../registry.repository.ts'
import { listWorksForUsageAfter, listWorksForUsageWrap } from '../work.repository.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import { agentRow } from '../registry.service.ts'
import { findSettingJson, upsertSetting } from '../settings.repository.ts'
import { ingestUsage, usageCheckpoint } from '../usage.service.ts'
import type { ManagementCall } from './agents.service.ts'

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
    if (page.through === before) return 'held'
  }
  return 'more'
}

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
  await aggregateWorkUsage(call)
}

async function aggregateWorkUsage(call: ManagementCall): Promise<void> {
  const rawCursor = await findSettingJson(call.db, 'work_usage_sweep_cursor')
  const initial: unknown = rawCursor !== undefined ? JSON.parse(rawCursor) : ''
  if (typeof initial !== 'string') throw new Error('Invalid work usage sweep cursor')
  let cursor = initial
  for (;;) {
    const after = await listWorksForUsageAfter(call.db, cursor, 20)
    const wrapped =
      after.length < 20 && cursor !== ''
        ? await listWorksForUsageWrap(call.db, cursor, 20 - after.length)
        : []
    const rows = [...after, ...wrapped]
    for (const work of rows) {
      try {
        await drainUsage(
          call,
          {
            agentId: `work:${work.workId}`,
            objectName: workObjectName(work.assigneeAgentId, work.workId),
          },
          5,
        )
      } catch (error) {
        console.error(
          'Work usage aggregation failed',
          work.workId,
          error instanceof Error ? error.message : safeFailure(error),
        )
      }
    }
    const last = rows.at(-1)
    if (last !== undefined) {
      cursor = last.workId
      await upsertSetting(call.db, 'work_usage_sweep_cursor', JSON.stringify(cursor))
    }
    if (rows.length < 20 || cursor === initial) break
  }
}
