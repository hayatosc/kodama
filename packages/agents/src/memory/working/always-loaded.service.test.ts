import { uuidv7 } from '../../lib/uuid.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { runBatch } from '../../lib/reylo.ts'
import { afterNextMemoryRecordsRead, context, db, record, write } from '../../testing/memory.ts'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { searchMemory } from '../store/search.service.ts'
import { applyOperation } from '../store/records.service.ts'
import type { Scope } from '../store/db.ts'
import { insertMemoryRecordStatement } from '../store/records.repository.ts'
import { deleteAlwaysLoaded } from '../../testing/test-db.repository.ts'
import { SEARCH_VERSION } from '../../lib/search-text.ts'
import {
  AGENT_FACT_BUDGET,
  AGENT_INSTRUCTION_BUDGET,
  refreshAlwaysLoaded,
  renderAlwaysLoaded,
  refreshAlwaysLoadedIfChanged,
  REVISION_CHECK_INTERVAL_MS,
  SHARED_MEMORY_BUDGET,
  storedMemoryText,
  updateLocalTasks,
} from './always-loaded.service.ts'
import { storedMemoryCopy } from '../../agent/local-db/memory.repository.ts'
import { seedOnce } from '../../testing/management.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

describe('always-loaded cache revisions', () => {
  it('keeps workspace scope separate from a shared scope with the same id', async () => {
    const agentId = uuidv7()
    const room = uuidv7()
    await write({
      scope: `workspace:${room}`,
      kind: 'instruction',
      content: 'Workspace decision',
      sourceAgentId: agentId,
    })
    await write({
      scope: `shared:${room}`,
      kind: 'instruction',
      content: 'Shared same-suffix decision',
      sourceAgentId: agentId,
    })
    const roomPrompt = await renderAlwaysLoaded(db, agentId, [], room)
    expect(roomPrompt.text).toContain('Workspace decision')
    expect(roomPrompt.text).not.toContain('Shared same-suffix decision')
    const sharedPrompt = await renderAlwaysLoaded(db, agentId, [room])
    expect(sharedPrompt.text).toContain('Shared same-suffix decision')
    expect(sharedPrompt.text).not.toContain('Workspace decision')
  })

  it('materializes only the current workspace scope for a room prompt', async () => {
    const agentId = uuidv7()
    const room = uuidv7()
    const otherRoom = uuidv7()
    await write({
      scope: `workspace:${room}`,
      kind: 'instruction',
      content: 'Room decision: cite primary papers',
      sourceAgentId: agentId,
    })
    await write({
      scope: `workspace:${otherRoom}`,
      kind: 'instruction',
      content: 'Other room secret',
      sourceAgentId: agentId,
    })
    const rendered = await renderAlwaysLoaded(db, agentId, [], room)
    expect(rendered.text).toContain('Room decision: cite primary papers')
    expect(rendered.text).not.toContain('Other room secret')
    expect(rendered.revisions[`workspace:${room}`]).toBeDefined()
    expect(rendered.revisions[`workspace:${otherRoom}`]).toBeUndefined()
  })

  it('marks an empty fallback row stale on updateLocalTasks so onlyIfChanged renders memory immediately', async () => {
    const agentId = uuidv7()
    await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Always verify checksums',
      sourceAgentId: agentId,
    })
    const clock = Date.now()
    const rendered = await runInDurableObject(
      env.AGENTS.getByName(agentId),
      async (_instance, state) => {
        const local = await openLocalDb(state.storage)
        deleteAlwaysLoaded(local.sql)
        const memory = {
          env,
          agentId: () => agentId,
          local: () => Promise.resolve(local),
          sharedSpaces: () => Promise.resolve([]),
          now: () => clock,
        }
        await updateLocalTasks(memory, [
          {
            slug: 'verify-build',
            title: 'Verify build',
            status: 'in_progress',
            summary: 'Step 1',
          },
        ])
        expect(storedMemoryCopy(local)?.checkedAt).toBe(0)
        await refreshAlwaysLoadedIfChanged(memory)
        return storedMemoryText(memory)
      },
    )
    expect(rendered).toContain('Always verify checksums')
  })

  it('refreshes a warm notes budget after search promotes an excluded equal-importance fact', async () => {
    const agentId = uuidv7()
    const scope: Scope = `agent:${agentId}`
    const left = 'alpha'.padEnd(800, '.')
    const right = 'bravo'.padEnd(800, '.')
    const leftId = await write({ scope, kind: 'fact', content: left, sourceAgentId: agentId })
    const rightId = await write({ scope, kind: 'fact', content: right, sourceAgentId: agentId })
    await runInDurableObject(env.AGENTS.getByName(agentId), async (_, state) => {
      const local = await openLocalDb(state.storage)
      let clock = Date.now()
      const memory = {
        env,
        agentId: () => agentId,
        local: () => Promise.resolve(local),
        sharedSpaces: () => Promise.resolve([]),
        now: () => clock,
      }
      await refreshAlwaysLoaded(memory)
      const initial = await storedMemoryText(memory)
      const [visible, excluded, id] =
        leftId < rightId ? ([left, right, rightId] as const) : ([right, left, leftId] as const)
      expect(initial).toContain(visible)
      expect(initial).not.toContain(excluded)
      const found = await searchMemory(db, {
        query: excluded.slice(0, 5),
        scopes: [scope],
        now: clock,
      })
      expect(found.map((row) => row.id)).toEqual([id])
      expect(await record(id)).toMatchObject({ revision: 1, useCount: 1, lastUsedAt: clock })
      clock += REVISION_CHECK_INTERVAL_MS
      await refreshAlwaysLoadedIfChanged(memory)
      const refreshed = await storedMemoryText(memory)
      expect(refreshed).toContain(excluded)
      expect(refreshed).not.toContain(visible)
    })
  })

  it('refreshes shared instruction visibility as non-prompt overrides change', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    const content = 'Use the shared build procedure'
    const overrides = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content,
      sourceAgentId: agentId,
    })
    const alternate = 'Use the shared test procedure'
    const alternateId = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: alternate,
      sourceAgentId: agentId,
    })
    await runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      let clock = Date.now()
      const memory = {
        env,
        agentId: () => agentId,
        local: () => Promise.resolve(local),
        sharedSpaces: () => Promise.resolve([space]),
        now: () => clock,
      }
      const prompt = async () => {
        clock += REVISION_CHECK_INTERVAL_MS
        await refreshAlwaysLoadedIfChanged(memory)
        return storedMemoryText(memory)
      }
      expect(await prompt()).toContain(content)
      const event = {
        scope: `agent:${agentId}`,
        kind: 'event',
        origin: 'consolidation',
        observedAt: clock,
        sourceAgentId: agentId,
      } as const
      const first = await applyOperation(db, context(clock), {
        type: 'write',
        record: { ...event, content: 'First event', overrides },
      })
      if (first.status !== 'applied') throw new Error('Expected write')
      expect(await prompt()).not.toContain(content)
      const second = await applyOperation(db, context(clock), {
        type: 'supersede',
        oldId: first.recordId,
        oldRevision: 1,
        record: { ...event, content: 'Second event', overrides: alternateId },
      })
      if (second.status !== 'applied') throw new Error('Expected replacement')
      const retargeted = await prompt()
      expect(retargeted).toContain(content)
      expect(retargeted).not.toContain(alternate)
      const third = await applyOperation(db, context(clock), {
        type: 'supersede',
        oldId: second.recordId,
        oldRevision: 1,
        record: { ...event, content: 'Third event', overrides },
      })
      if (third.status !== 'applied') throw new Error('Expected replacement')
      expect(await prompt()).not.toContain(content)
      await applyOperation(db, context(clock), {
        type: 'invalidate',
        id: third.recordId,
        revision: 1,
        reason: 'No longer applies',
        evidence: event,
      })
      expect(await prompt()).toContain(content)
    })
  })

  it('detects a shared replacement committed between reading content and storing its revision', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    const oldId = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Deploy to the old region',
      sourceAgentId: agentId,
      required: true,
    })
    const stub = env.AGENTS.getByName(agentId)
    let clock = Date.now()
    const texts = await runInDurableObject(stub, async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const memory = {
        env,
        agentId: () => agentId,
        local: () => Promise.resolve(local),
        sharedSpaces: () => Promise.resolve([space]),
        now: () => clock,
      }
      afterNextMemoryRecordsRead(
        env.MEMORY_DB,
        async () => {
          const result = await applyOperation(db, context(clock), {
            type: 'supersede',
            oldId,
            oldRevision: 1,
            record: {
              scope: `shared:${space}`,
              kind: 'instruction',
              content: 'Deploy to the new region',
              origin: 'consolidation',
              sourceAgentId: agentId,
              observedAt: clock,
              required: true,
            },
          })
          expect(result.status).toBe('applied')
        },
        2,
      )
      await refreshAlwaysLoaded(memory)
      const initial = await storedMemoryText(memory)
      clock += REVISION_CHECK_INTERVAL_MS - 1
      await refreshAlwaysLoadedIfChanged(memory)
      const early = await storedMemoryText(memory)
      clock += 1
      await refreshAlwaysLoadedIfChanged(memory)
      return { initial, early, late: await storedMemoryText(memory) }
    })

    expect(texts.initial).toContain('Deploy to the old region')
    expect(texts.initial).not.toContain('Deploy to the new region')
    expect(texts.early).toBe(texts.initial)
    expect(texts.late).toContain('Deploy to the new region')
    expect(texts.late).not.toContain('Deploy to the old region')
  })
})

describe('always-loaded budgets', () => {
  function block(text: string, label: string) {
    const lines = text.split('\n')
    const start = lines.findIndex((line) => line === label)
    expect(start).toBeGreaterThan(-1)
    const end = lines.findIndex((line, index) => index > start && !line.startsWith('- '))
    const body = lines.slice(start + 1, end === -1 ? undefined : end)
    const used = body.reduce((sum, line) => sum + line.length + 1, 0)
    return { body, used }
  }

  it('keeps instructions and facts in separate static-header budgets alongside shared records', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    const padded = (label: string) => label.padEnd(100, '.')
    await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: padded('Standing instruction 0'),
      sourceAgentId: agentId,
      importance: 0.1,
    })
    for (let index = 0; index < 20; index++) {
      await write({
        scope: `agent:${agentId}`,
        kind: 'fact',
        content: padded(`Agent fact ${index}`),
        sourceAgentId: agentId,
        importance: 0.9 + index / 1000,
      })
      if (index < 15) {
        await write({
          scope: `shared:${space}`,
          kind: 'fact',
          content: padded(`Shared fact ${index}`),
          sourceAgentId: agentId,
          importance: index / 100,
        })
      }
    }

    const { text } = await renderAlwaysLoaded(db, agentId, [space])

    expect([AGENT_INSTRUCTION_BUDGET, AGENT_FACT_BUDGET, SHARED_MEMORY_BUDGET]).toEqual([
      1_200, 1_500, 1_000,
    ])
    const instructions = block(text, 'INSTRUCTIONS')
    const notes = block(text, 'NOTES')
    const shared = block(text, 'SHARED')
    expect(instructions.body).toEqual([`- ${padded('Standing instruction 0')}`])
    expect(notes.used).toBe(14 * 103)
    expect(shared.used).toBe(9 * 103)
    expect(notes.body[0]).toBe(`- ${padded('Agent fact 19')}`)
    expect(text).not.toContain('Agent fact 5.')
    expect(shared.body[0]).toBe(`- ${padded('Shared fact 14')}`)
    expect(text).not.toContain('Shared fact 5.')
  })

  it('cuts a required shared record longer than the whole budget instead of dropping it', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    const rule = 'Team rule: '.padEnd(1_100, 'x')
    await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: rule,
      sourceAgentId: agentId,
      importance: 1,
      required: true,
    })

    const { text } = await renderAlwaysLoaded(db, agentId, [space])

    const shared = block(text, 'SHARED')
    expect(shared.body).toHaveLength(1)
    expect(shared.body[0]).toMatch(/^- Team rule: x+ … \(truncated; memory_search has the rest\)$/)
    expect(shared.used).toBe(SHARED_MEMORY_BUDGET)
  })

  it('leaves out an oversized record when too little budget is left for a useful cut', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'First rule '.padEnd(950, 'a'),
      sourceAgentId: agentId,
      importance: 1,
      required: true,
    })
    await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Second rule '.padEnd(1_100, 'b'),
      sourceAgentId: agentId,
      importance: 0.5,
    })

    const { text } = await renderAlwaysLoaded(db, agentId, [space])

    const shared = block(text, 'SHARED')
    expect(shared.body).toEqual([`- ${'First rule '.padEnd(950, 'a')}`])
    expect(text).not.toContain('Second rule')
  })

  it('fits shared records by priority across spaces, not by configured space order', async () => {
    const agentId = uuidv7()
    const first = uuidv7()
    const second = uuidv7()
    const instruction = 'Priority instruction'.padEnd(600, '.')
    await write({
      scope: `shared:${first}`,
      kind: 'fact',
      content: 'Lower priority'.padEnd(600, '.'),
      sourceAgentId: agentId,
      importance: 0.1,
    })
    await write({
      scope: `shared:${second}`,
      kind: 'instruction',
      content: instruction,
      sourceAgentId: agentId,
      importance: 0.9,
    })
    const { text } = await renderAlwaysLoaded(db, agentId, [first, second])
    expect(block(text, 'SHARED').body).toEqual([`- ${instruction}`])
  })

  it('applies overrides before limiting the rows a block reads', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    const now = Date.now()
    const row = (id: string, scope: Scope, importance: number, overrides: string | null = null) =>
      insertMemoryRecordStatement(db, {
        id,
        scope,
        kind: 'fact',
        content: 'x',
        searchVersion: SEARCH_VERSION,
        origin: 'remember',
        sourceAgentId: agentId,
        sourceEntryFrom: null,
        sourceEntryTo: null,
        runId: 'override-limit',
        importance,
        required: false,
        overrides,
        observedAt: now,
        createdAt: now,
        updatedAt: now,
      })
    const sharedIds = Array.from({ length: 255 }, (_, index) => `${space}-${index}`)
    const sharedRows = sharedIds.map((id, index) => row(id, `shared:${space}`, 1 - index / 1000))
    const overrides = sharedIds
      .slice(0, 10)
      .map((targetId, index) => row(`${agentId}-${index}`, `agent:${agentId}`, 0.5, targetId))
    const statements = [...sharedRows, ...overrides]
    for (let offset = 0; offset < statements.length; offset += 100) {
      await runBatch(db, statements.slice(offset, offset + 100))
    }

    const { text } = await renderAlwaysLoaded(db, agentId, [space])

    expect(block(text, 'SHARED').body).toHaveLength(245)
  })
})
