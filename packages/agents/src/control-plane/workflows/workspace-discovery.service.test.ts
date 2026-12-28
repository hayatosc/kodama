import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { memoryDb } from '../../memory/store/db.ts'
import { applyOperation, type NewRecord } from '../../memory/store/records.service.ts'
import { workspaceScope } from '../../memory/store/db.ts'
import {
  discoverWorkspaces,
  workspaceOverview,
  workspaceStatus,
} from './workspace-discovery.service.ts'
import { WorkspaceObject } from '../../agent/workspace/object.ts'
import * as workspaceRepository from '../workspace.repository.ts'
import { findWorkspaceById } from '../workspace.repository.ts'

describe('workspace discovery service', () => {
  let first: string
  let second: string
  let activeId: string
  let archivedId: string

  beforeAll(async () => {
    first = await newAgentId()
    second = await newAgentId()
    const active = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '研究メンバー',
      instructions: '論文の比較と根拠確認',
      memberIds: [first, second],
    })
    activeId = active.workspaceId
    const archived = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '別室アーカイブ',
      instructions: '別テーマ',
      memberIds: [first],
    })
    archivedId = archived.workspaceId
    await exports.default.archiveWorkspace(archivedId, { requestId: uuidv7() })
  })

  it('searches names and goals with bounded pagination', async () => {
    const byName = await discoverWorkspaces(env, management, { query: '研究' })
    expect(byName.workspaces.map((item) => item.workspaceId)).toEqual([activeId])
    expect(byName.workspaces[0]?.goals).toBe('論文の比較と根拠確認')
    const byGoal = await discoverWorkspaces(env, management, { query: '根拠確認' })
    expect(byGoal.workspaces.map((item) => item.workspaceId)).toEqual([activeId])
    const page = await discoverWorkspaces(env, management, { limit: 1 })
    expect(page.workspaces).toHaveLength(1)
    expect(page.nextCursor).toBeTypeOf('string')
    const next = await discoverWorkspaces(env, management, {
      limit: 1,
      cursor: page.nextCursor ?? '',
    })
    expect(next.workspaces).toHaveLength(1)
    expect(next.workspaces[0]?.workspaceId).not.toBe(page.workspaces[0]?.workspaceId)
    expect(
      (await discoverWorkspaces(env, management, { status: 'archived' })).workspaces.map(
        (w) => w.workspaceId,
      ),
    ).toEqual([archivedId])
  })

  it('leaves an idle room asleep after reading a filtered snapshot', async () => {
    const stub = env.AGENTS.getByName(workspaceObjectName(archivedId))
    await runInDurableObject(stub, async (_, state) => state.storage.deleteAlarm())
    await discoverWorkspaces(env, management, { query: 'no match' })
    expect(await runInDurableObject(stub, async (_, state) => state.storage.getAlarm())).toBeNull()
  })

  it('lists waiting workspaces from directory projections without room history', async () => {
    await exports.default.sendWorkspaceMessage(activeId, {
      requestId: uuidv7(),
      content: '了解',
      mentions: [],
    })
    const waiting = await discoverWorkspaces(env, management, { waiting: true })
    expect(waiting.workspaces.map((item) => item.workspaceId)).toContain(activeId)
    expect(waiting.workspaces.map((item) => item.workspaceId)).not.toContain(archivedId)
    const all = await discoverWorkspaces(env, management, { waiting: false })
    expect(all.workspaces.map((item) => item.workspaceId)).toContain(archivedId)
  })

  it('does not report live members deleted from a stale directory projection', async () => {
    const liveFirst = await newAgentId()
    const liveSecond = await newAgentId()
    const created = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Stale Directory Room',
      instructions: 'Live membership check',
      memberIds: [liveFirst, liveSecond],
    })
    await management
      .prepare('UPDATE workspaces SET member_ids_json = json_array(?) WHERE workspace_id = ?')
      .bind(liveFirst, created.workspaceId)
      .run()
    const page = await discoverWorkspaces(env, management, { query: 'Stale Directory Room' })
    const item = page.workspaces.find((entry) => entry.workspaceId === created.workspaceId)
    expect(item?.members.find((member) => member.agentId === liveSecond)?.status).not.toBe(
      'deleted',
    )
    expect(item?.members.map((member) => member.agentId)).toContain(liveSecond)
  })

  it('applies status and waiting filters to live rooms when the directory is stale', async () => {
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '古い一覧の部屋',
      instructions: '状態の確認',
      memberIds: [first],
    })
    const makeStale = () =>
      management
        .prepare(
          "UPDATE workspaces SET status = 'active', projection_revision = 0, last_message_seq = 9, read_position = 0 WHERE workspace_id = ?",
        )
        .bind(room.workspaceId)
        .run()
    await makeStale()
    const query = { query: '古い一覧の部屋' }
    expect(
      (await discoverWorkspaces(env, management, { ...query, waiting: true })).workspaces,
    ).toEqual([])
    await exports.default.archiveWorkspace(room.workspaceId, { requestId: uuidv7() })
    await makeStale()
    expect(
      (await discoverWorkspaces(env, management, { ...query, status: 'active' })).workspaces,
    ).toEqual([])
    const repaired = await discoverWorkspaces(env, management, { ...query, status: 'archived' })
    expect(repaired.workspaces.map((item) => item.workspaceId)).toEqual([room.workspaceId])
  })

  it('finds names whose non-ASCII letters differ only in case', async () => {
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Équipe Été',
      instructions: 'planning',
      memberIds: [first],
    })
    for (const query of ['équipe', 'ÉQUIPE', 'été', 'É'])
      expect(
        (await discoverWorkspaces(env, management, { query })).workspaces.map((w) => w.workspaceId),
      ).toContain(room.workspaceId)
    expect((await discoverWorkspaces(env, management, { query: 'àquipe' })).workspaces).toEqual([])
  })

  it('matches live Unicode names and waiting state even when all projected fields disagree', async () => {
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'İstanbul',
      instructions: 'Kelvin',
      memberIds: [first],
    })
    await exports.default.sendWorkspaceMessage(room.workspaceId, {
      requestId: uuidv7(),
      content: '了解',
    })
    await management
      .prepare(
        "UPDATE workspaces SET name = 'old', instructions = 'old', status = 'archived', last_message_seq = 0, projection_revision = 0 WHERE workspace_id = ?",
      )
      .bind(room.workspaceId)
      .run()
    for (const query of ['stanbul', 'kelvin', 'i']) {
      const page = await discoverWorkspaces(env, management, {
        query,
        waiting: true,
        status: 'active',
      })
      expect(page.workspaces.map((item) => item.workspaceId)).toContain(room.workspaceId)
    }
  })

  it('keeps live overview and status when the directory cannot be repaired', async () => {
    await management
      .prepare("UPDATE workspaces SET name = 'old', projection_revision = 0 WHERE workspace_id = ?")
      .bind(activeId)
      .run()
    {
      using repair = vi
        .spyOn(workspaceRepository, 'projectWorkspaceDirectory')
        .mockRejectedValue(new Error('projection unavailable'))
      for (const read of [workspaceOverview, workspaceStatus]) {
        expect(await read(env, management, activeId)).toMatchObject({
          available: true,
          name: '研究メンバー',
          freshness: 'stale',
        })
      }
      expect(repair).toHaveBeenCalledTimes(2)
    }
    await workspaceStatus(env, management, activeId)
  })

  it('reads only room-scope decisions in overview and reports freshness', async () => {
    const now = Date.now()
    const write = async (record: NewRecord) => {
      const result = await applyOperation(
        memoryDb(env.MEMORY_DB),
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
        { type: 'write', record },
      )
      expect(result).toMatchObject({ status: 'applied', replayed: false })
    }
    await write({
      scope: workspaceScope(activeId),
      kind: 'fact',
      content: 'ROOM_DECISION: exclude secondary sources.',
      origin: 'extraction',
      sourceKind: 'workspace',
      sourceAgentId: activeId,
      observedAt: now,
    })
    await write({
      scope: `agent:${first}`,
      kind: 'instruction',
      content: 'PRIVATE_AGENT_SECRET',
      origin: 'extraction',
      sourceKind: 'workspace',
      sourceAgentId: activeId,
      observedAt: now,
    })
    await write({
      scope: 'shared:global',
      kind: 'instruction',
      content: 'SHARED_SECRET',
      origin: 'shared',
      sourceAgentId: 'memory',
      observedAt: now,
    })
    const overview = await workspaceOverview(env, management, activeId)
    expect(overview.available).toBe(true)
    expect(overview.goals).toBe('論文の比較と根拠確認')
    expect(overview.members?.map((member) => member.agentId)).toEqual([first, second])
    const contents = overview.decisions?.map((decision) => decision.content) ?? []
    expect(contents).toContain('ROOM_DECISION: exclude secondary sources.')
    expect(contents.join(' ')).not.toContain('PRIVATE_AGENT_SECRET')
    expect(contents.join(' ')).not.toContain('SHARED_SECRET')
    expect(overview.freshness).toBe('fresh')
    const status = await workspaceStatus(env, management, activeId)
    expect(status.available).toBe(true)
    expect(status.freshness).toBe('fresh')
  })

  it('marks overview stale when room history fails', async () => {
    const spy = vi
      .spyOn(WorkspaceObject.prototype, 'workspaceHistory')
      .mockRejectedValueOnce(new Error('history unavailable'))
    const overview = await workspaceOverview(env, management, activeId)
    spy.mockRestore()
    expect(overview.available).toBe(true)
    expect(overview.freshness).toBe('stale')
    expect(overview.recentTopics).toEqual([])
  })

  it('backfills empty goal projections for existing workspaces during search', async () => {
    await management
      .prepare('UPDATE workspaces SET instructions = ? WHERE workspace_id = ?')
      .bind('', activeId)
      .run()
    const found = await discoverWorkspaces(env, management, { query: '根拠確認' })
    expect(found.workspaces.map((item) => item.workspaceId)).toEqual([activeId])
    expect((await findWorkspaceById(management, activeId))?.instructions).toBe(
      '論文の比較と根拠確認',
    )
  })

  it('rejects unknown workspace ids', async () => {
    await expect(workspaceOverview(env, management, uuidv7())).rejects.toThrow('Unknown workspace')
  })
  it('keeps large Japanese discovery pages within 128 KiB and paginates without loss or duplicates', async () => {
    const members = await Promise.all(Array.from({ length: 40 }, () => newAgentId()))
    const created: string[] = []
    const goals = `大規模検索用の目標${'あ'.repeat(990)}`
    for (let index = 0; index < 20; index++) {
      const workspace = await exports.default.createWorkspace({
        requestId: `large-discovery-${index}`,
        name: `大規模ルーム${String(index + 1).padStart(2, '0')}`,
        instructions: goals,
        memberIds: members,
      })
      created.push(workspace.workspaceId)
    }
    {
      using snapshots = vi.spyOn(WorkspaceObject.prototype, 'workspaceDiscoveryState')
      const broad = await discoverWorkspaces(env, management, { status: 'active', limit: 3 })
      expect(broad.workspaces).toHaveLength(3)
      expect(broad.nextCursor).toBeDefined()
      expect(snapshots).toHaveBeenCalledTimes(4)
    }
    const firstPage = await discoverWorkspaces(env, management, { limit: 20 })
    expect(firstPage.workspaces.length).toBeLessThan(20)
    const deferredId = created.find(
      (workspaceId) => !firstPage.workspaces.some((item) => item.workspaceId === workspaceId),
    )
    if (deferredId === undefined) throw new Error('Missing deferred workspace')
    await management
      .prepare('UPDATE workspaces SET instructions = ? WHERE workspace_id = ?')
      .bind('legacy-stale-instructions', deferredId)
      .run()
    const seen = new Set<string>()
    const pageSizes: number[] = []
    let cursor: string | undefined
    for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
      const page = await discoverWorkspaces(env, management, {
        limit: 20,
        ...(cursor === undefined ? {} : { cursor }),
      })
      expect(new TextEncoder().encode(JSON.stringify(page)).byteLength).toBeLessThanOrEqual(
        128 * 1024,
      )
      pageSizes.push(page.workspaces.length)
      if (pageIndex === 0) {
        expect(page.workspaces.some((item) => item.workspaceId === deferredId)).toBe(false)
        const deferred = await management
          .prepare('SELECT instructions FROM workspaces WHERE workspace_id = ?')
          .bind(deferredId)
          .first<{ instructions: string }>()
        expect(deferred?.instructions).toBe('legacy-stale-instructions')
      }
      for (const item of page.workspaces) {
        expect(seen.has(item.workspaceId)).toBe(false)
        seen.add(item.workspaceId)
      }
      if (page.nextCursor === undefined) break
      cursor = page.nextCursor
    }
    expect(pageSizes[0]).toBeLessThan(20)
    expect(pageSizes.length).toBeGreaterThan(1)
    for (const workspaceId of created) expect(seen.has(workspaceId)).toBe(true)
    const repaired = await management
      .prepare('SELECT instructions FROM workspaces WHERE workspace_id = ?')
      .bind(deferredId)
      .first<{ instructions: string }>()
    expect(repaired?.instructions).toBe(goals)
  }, 120_000)

  it('omits a continuation cursor when only a filtered legacy final row remains', async () => {
    const legacy = await exports.default.createWorkspace({
      requestId: 'legacy-filtered-first',
      name: '別名の古い部屋',
      instructions: '一致しない目標',
      memberIds: [await newAgentId()],
    })
    const match = await exports.default.createWorkspace({
      requestId: 'legacy-filtered-match',
      name: '該当する部屋',
      instructions: '該当する目標',
      memberIds: [await newAgentId()],
    })
    await management
      .prepare('UPDATE workspaces SET name = ?, instructions = ? WHERE workspace_id = ?')
      .bind('該当レガシー', '該当レガシー', legacy.workspaceId)
      .run()
    const page = await discoverWorkspaces(env, management, { query: '該当', limit: 10 })
    expect(page.workspaces.map((item) => item.workspaceId)).toEqual([match.workspaceId])
    expect(page.nextCursor).toBeUndefined()
    expect(page.workspaces.some((item) => item.workspaceId === legacy.workspaceId)).toBe(false)
  })

  it('repairs a discarded legacy nonmatch so a repeated search reaches the matching row', async () => {
    const match = await exports.default.createWorkspace({
      requestId: 'discard-repair-match',
      name: '該当する部屋',
      instructions: '該当する目標',
      memberIds: [await newAgentId()],
    })
    const legacy = await exports.default.createWorkspace({
      requestId: 'discard-repair-legacy',
      name: '古い部屋',
      instructions: '別目標',
      memberIds: [await newAgentId()],
    })
    await management
      .prepare('UPDATE workspaces SET instructions = ? WHERE workspace_id = ?')
      .bind('', legacy.workspaceId)
      .run()
    const first = await discoverWorkspaces(env, management, { query: '該当', limit: 1 })
    expect(first.workspaces.map((item) => item.workspaceId)).toEqual([match.workspaceId])
    expect((await findWorkspaceById(management, legacy.workspaceId))?.instructions).toBe('別目標')
    const second = await discoverWorkspaces(env, management, { query: '該当', limit: 1 })
    expect(second.workspaces.map((item) => item.workspaceId)).toEqual([match.workspaceId])
  })

  it('keeps live results and other rows when one deferred projection repair fails', async () => {
    const first = await exports.default.createWorkspace({
      requestId: 'repair-failure-first',
      name: '修復失敗A',
      instructions: '障害確認の目標A',
      memberIds: [await newAgentId()],
    })
    const second = await exports.default.createWorkspace({
      requestId: 'repair-failure-second',
      name: '修復失敗B',
      instructions: '障害確認の目標B',
      memberIds: [await newAgentId()],
    })
    await management
      .prepare('UPDATE workspaces SET instructions = ? WHERE workspace_id IN (?, ?)')
      .bind('', first.workspaceId, second.workspaceId)
      .run()
    const spy = vi
      .spyOn(workspaceRepository, 'projectWorkspaceDirectory')
      .mockRejectedValueOnce(new Error('projection write failed'))
    try {
      const page = await discoverWorkspaces(env, management, { query: '障害確認', limit: 10 })
      expect(page.workspaces.map((item) => item.workspaceId).sort()).toEqual(
        [first.workspaceId, second.workspaceId].sort(),
      )
      expect(page.workspaces.every((item) => item.goals.includes('障害確認の目標'))).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })
})
