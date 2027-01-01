import { safeFailure } from '../shared/errors.ts'
import { listAgentsAfterCursor, listAgentsWrap } from '../domains/registry/registry-db.ts'
import { listWorksForUsageAfter, listWorksForUsageWrap } from '../domains/registry/work-db.ts'
import { workObjectName } from '../domains/workspaces/work/object-name.ts'
import { agentRow } from '../domains/registry/registry.ts'
import { findSettingJson, upsertSetting } from '../domains/registry/settings.ts'
import { ingestUsage, usageCheckpoint } from '../domains/registry/usage.ts'
import type { ManagementCall } from '../domains/registry/agents.ts'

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
  const after = await listWorksForUsageAfter(call.db, initial, 20)
  const wrapped =
    after.length < 20 && initial !== ''
      ? await listWorksForUsageWrap(call.db, initial, 20 - after.length)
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
      console.error('Work usage aggregation failed', work.workId, safeFailure(error))
    }
  }
  const last = rows.at(-1)
  if (last !== undefined) {
    await upsertSetting(call.db, 'work_usage_sweep_cursor', JSON.stringify(last.workId))
  }
}
