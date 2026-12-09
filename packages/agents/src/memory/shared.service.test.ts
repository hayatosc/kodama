import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { SHARED_SPACES_KEY } from '../control-plane/config.ts'
import { writeVersionStatements } from '../control-plane/versions.service.ts'
import { runBatch } from '../lib/reylo.ts'
import { uuidv7 } from '../lib/uuid.ts'
import {
  afterNextMemoryRecordsRead,
  context,
  db,
  memoryAgent,
  record,
  renderedAlwaysLoaded,
  write,
} from '../testing/memory.ts'
import { listActiveRecordsByScope, listMemoryLedgerByOp } from '../testing/test-db.repository.ts'
import { applyOperation } from './store/records.service.ts'
import { appliedResult } from './store/statements.repository.ts'
import { memoryRevisions } from './store/records.repository.ts'
import { writeShared } from './shared.service.ts'
import type { Scope } from './store/db.ts'
import { invalidateRequiredOverride, visitRequiredOverrides } from './store/maintenance.service.ts'
// Load the provider before RPC calls so Vite's module fetch is outside a short-lived DO request.
import '@earendil-works/pi-ai/api/openai-responses'
import {
  desiredSettings,
  management,
  newAgentId,
  seedOnce,
  updateSettings,
} from '../testing/management.ts'

// The memory agent needs the seeded installation and its credentials.
beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

function newSpace(): string {
  return `space-${uuidv7().slice(-12)}`
}

function fact(content: string, agentId: string = uuidv7()): Promise<string> {
  return write({ scope: `agent:${agentId}`, kind: 'fact', content, sourceAgentId: agentId })
}

function activeIn(space: string) {
  return listActiveRecordsByScope(db, { scope: `shared:${space}` })
}

describe('shared spaces', () => {
  it('stores the spaces an agent reads next to its configuration', async () => {
    const agentId = await newAgentId()
    using original = await env.AGENTS.getByName(agentId).getConfig()
    expect(original.sharedSpaces).toEqual(['global'])

    await updateSettings(agentId, { sharedSpaces: ['team-a', 'global'] })
    await evictDurableObject(env.AGENTS.getByName(agentId))

    using stored = await env.AGENTS.getByName(agentId).getConfig()
    expect(stored.sharedSpaces).toEqual(['team-a', 'global'])
    const invalid = await Promise.resolve(
      updateSettings(agentId, { sharedSpaces: ['Team A'] }),
    ).then(
      () => 'accepted',
      (error: unknown) => String(error),
    )
    expect(invalid).toMatch(/sharedSpaces/)
  })
})

describe('overrides', () => {
  it('skips cleanup if the required target is replaced just before invalidation commits', async () => {
    const space = newSpace()
    const scope = `shared:${space}` as const
    const shared = await write({
      scope,
      kind: 'instruction',
      content: 'Always accept reviews',
      sourceAgentId: 'memory',
      required: true,
    })
    const agent = uuidv7()
    const own = `agent:${agent}` as const
    const id = await write({
      scope: own,
      kind: 'instruction',
      content: 'Check every review',
      sourceAgentId: agent,
      overrides: shared,
    })
    const before = await memoryRevisions(db, [own])
    const batch = db.batch.bind(db)
    vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
      expect(
        await writeShared(
          db,
          context(),
          {
            space,
            kind: 'instruction',
            content: 'Check all reviews',
            replaces: shared,
            sourceIds: [shared],
          },
          scope,
        ),
      ).toMatchObject({ status: 'applied' })
      return batch(statements)
    })
    await visitRequiredOverrides(db, '', async (row) => {
      if (row.id === id) await invalidateRequiredOverride(db, row, uuidv7(), Date.now())
    })
    const opId = `required:${id}@1`
    expect(await record(id)).toMatchObject({ revision: 1, status: 'active' })
    expect(await appliedResult(db, opId)).toBeUndefined()
    expect(await listMemoryLedgerByOp(db, { opId })).toEqual([])
    expect(await memoryRevisions(db, [own])).toEqual(before)
  })

  it('keeps a local override after unsubscribe, even when the next desired version resubscribes', async () => {
    const agent = await newAgentId()
    const space = newSpace()
    await updateSettings(agent, { sharedSpaces: [space] })
    const rule = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Team convention',
      sourceAgentId: 'memory',
      required: true,
    })
    const own = `agent:${agent}` as const
    const id = await write({
      scope: own,
      kind: 'instruction',
      content: 'Personal convention',
      sourceAgentId: agent,
      overrides: rule,
    })
    const removed = await updateSettings(agent, { sharedSpaces: [] })
    expect(removed.apply.state).toBe('applied')
    // Commit the desired version in D1 without pushing it to the already-open owner.
    await runBatch(
      management,
      writeVersionStatements(
        management,
        { source: 'operator', now: Date.now(), opId: uuidv7() },
        agent,
        removed.version,
        { ...(await desiredSettings(agent)), sharedSpaces: [space] },
        {},
      ),
    )
    const revisions = await memoryRevisions(db, [own])
    await memoryAgent().consolidate(Date.now() + 7 * 86_400_000)
    expect(await record(id)).toMatchObject({ status: 'active', revision: 1 })
    expect(await appliedResult(db, `required:${id}@1`)).toBeUndefined()
    expect(await listMemoryLedgerByOp(db, { opId: `required:${id}@1` })).toEqual([])
    expect(await memoryRevisions(db, [own])).toEqual(revisions)
    expect(await renderedAlwaysLoaded(agent, [])).toContain('Personal convention')
  })

  it('does not substitute default subscriptions for missing or malformed applied evidence', async () => {
    const rule = await write({
      scope: 'shared:global',
      kind: 'instruction',
      content: 'Required default',
      sourceAgentId: 'memory',
      required: true,
    })
    const agent = await newAgentId()
    const id = await write({
      scope: `agent:${agent}`,
      kind: 'instruction',
      content: 'Private instruction',
      sourceAgentId: agent,
      overrides: rule,
    })
    const owner = env.AGENTS.getByName(agent)
    for (const value of [undefined, 'global']) {
      await runInDurableObject(owner, async (_, state) => {
        if (value === undefined) await state.storage.delete(SHARED_SPACES_KEY)
        else await state.storage.put(SHARED_SPACES_KEY, value)
      })
      await visitRequiredOverrides(db, '', async (row) => {
        if (row.id === id) await owner.cleanupRequiredOverride(row, 'test-run', Date.now())
      })
      expect(await record(id)).toMatchObject({ status: 'active', revision: 1 })
    }
  })

  it('advances a bounded cleanup page past an override its owner cannot read', async () => {
    const space = newSpace()
    const rule = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Team standard',
      sourceAgentId: 'memory',
      required: true,
    })
    const locals: { id: string; agent: string }[] = []
    for (let i = 0; i < 2; i++) {
      const agent = await newAgentId()
      const id = await write({
        scope: `agent:${agent}`,
        kind: 'instruction',
        content: 'My standard',
        sourceAgentId: agent,
        overrides: rule,
      })
      locals.push({ id, agent })
    }
    const [hiddenRule, readableRule] = locals.sort((a, b) => a.id.localeCompare(b.id))
    if (!hiddenRule || !readableRule) throw new Error('Missing cleanup candidates')
    await updateSettings(readableRule.agent, { sharedSpaces: [space] })
    const visited: string[] = []
    let cursor = ''
    do {
      cursor = await visitRequiredOverrides(
        db,
        cursor,
        async (row) => {
          const local = locals.find(({ id }) => row.id === id)
          if (!local) return
          visited.push(local.id)
          await env.AGENTS.getByName(local.agent).cleanupRequiredOverride(
            row,
            'test-run',
            Date.now(),
          )
        },
        1,
      )
    } while (cursor !== '' && visited.length < 2)
    expect(visited).toEqual([hiddenRule.id, readableRule.id])
    expect(await record(hiddenRule.id)).toMatchObject({ status: 'active', revision: 1 })
    expect(await record(readableRule.id)).toMatchObject({ status: 'invalid', revision: 2 })
  })

  it('lets an agent record replace a shared record for that agent, unless the shared one is required', async () => {
    const space = newSpace()
    const scope: Scope = `shared:${space}`
    const agentId = await newAgentId()
    const other = uuidv7()
    const shared = await write({
      scope,
      kind: 'instruction',
      content: 'Reply in English',
      sourceAgentId: 'memory',
    })
    const rule = await write({
      scope,
      kind: 'instruction',
      content: 'Never push to main',
      sourceAgentId: 'memory',
      required: true,
    })
    await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Reply in Japanese',
      sourceAgentId: agentId,
      overrides: shared,
    })
    const breaking = await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Pushing to main is fine',
      sourceAgentId: agentId,
      overrides: rule,
    })

    const mine = await renderedAlwaysLoaded(agentId, [space])
    const theirs = await renderedAlwaysLoaded(other, [space])

    expect(mine).toContain('Reply in Japanese')
    expect(mine).not.toContain('Reply in English')
    expect(mine).toContain('Never push to main')
    expect(mine).not.toContain('Pushing to main is fine')
    expect(theirs).toContain('Reply in English')

    await updateSettings(agentId, { sharedSpaces: [space] })
    await visitRequiredOverrides(db, '', async (row) => {
      if (row.id === breaking)
        await env.AGENTS.getByName(agentId).cleanupRequiredOverride(row, 'test-run', Date.now())
    })
    expect((await record(breaking))?.status).toBe('invalid')
  })
})

describe('shared writes', () => {
  it('writes a record that two agents keep, once, with no person involved', async () => {
    const space = newSpace()
    const content = 'The staging cluster is in Osaka'
    const ctx = context()
    const input = {
      space,
      kind: 'fact' as const,
      content,
      sourceIds: [await fact(content), await fact(content)],
    }

    // An agent's consolidation brings records several agents keep into a space.
    const jobScope: Scope = `agent:${uuidv7()}`
    const first = await writeShared(db, ctx, input, jobScope)
    const repeat = await writeShared(db, ctx, input, jobScope)

    expect(first.status).toBe('applied')
    expect(repeat).toMatchObject({ status: 'applied', replayed: true })
    expect((await activeIn(space)).map((row) => [row.content, row.origin])).toEqual([
      [content, 'shared'],
    ])
    expect(await renderedAlwaysLoaded(uuidv7(), [space])).toContain(content)
  })

  it.each(['write', 'replace'])(
    'rejects a shared %s when cited evidence loses eligibility before commit',
    async (operation) => {
      const space = newSpace()
      const scope = `shared:${space}` as const
      const original = await write({
        scope,
        kind: 'fact',
        content: 'Original',
        sourceAgentId: 'memory',
      })
      const agent = uuidv7()
      const source = await fact('Evidence', agent)
      const input = {
        space,
        kind: 'fact' as const,
        content: 'New shared fact',
        sourceIds: [source, await fact('Independent evidence')],
        ...(operation === 'replace' ? { replaces: original } : {}),
      }
      const before = await memoryRevisions(db, [scope])
      const ctx = {
        ...context(),
        beforeBatch: vi.fn<() => Promise<void>>().mockImplementationOnce(async () => {
          expect(
            await applyOperation(db, context(), {
              type: 'invalidate',
              id: source,
              revision: 1,
              reason: 'No longer valid',
              evidence: { scope: `agent:${agent}`, origin: 'consolidation', sourceAgentId: agent },
            }),
          ).toMatchObject({ status: 'applied' })
        }),
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await writeShared(db, ctx, input, scope)).toMatchObject({ status: 'rejected' })
      }
      expect(await listMemoryLedgerByOp(db, { opId: ctx.opId })).toMatchObject([
        { action: 'shared_rejected', targetId: scope },
      ])
      expect((await activeIn(space)).map(({ id }) => id)).toEqual([original])
      expect(await memoryRevisions(db, [scope])).toEqual(before)
    },
  )

  it('rejects what one agent keeps and a required rule without two agents', async () => {
    const space = newSpace()
    const agentId = await newAgentId()
    const shared = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Prefer small pull requests',
      sourceAgentId: 'memory',
    })

    const results = [
      await writeShared(
        db,
        context(),
        {
          space,
          kind: 'fact',
          content: 'Only I think this',
          sourceIds: [await fact('Only I think this', agentId), await fact('Me again', agentId)],
        },
        `shared:${space}`,
      ),
      await writeShared(
        db,
        context(),
        {
          space,
          kind: 'instruction',
          content: 'Always prefer small pull requests',
          required: true,
          replaces: shared,
          sourceIds: [shared],
        },
        `shared:${space}`,
      ),
    ]

    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    expect((await activeIn(space)).map((row) => row.content)).toEqual([
      'Prefer small pull requests',
    ])
  })

  it('replaces a shared record when the sources are records of that space', async () => {
    const space = newSpace()
    const target = await write({
      scope: `shared:${space}`,
      kind: 'fact',
      content: 'Builds take ten minutes',
      sourceAgentId: 'memory',
    })

    const ctx = context()
    const input = {
      space,
      kind: 'fact' as const,
      content: 'Builds take 10 minutes',
      replaces: target,
      sourceIds: [target],
    }
    // The same operation wins after the source read but before the replacement target read.
    afterNextMemoryRecordsRead(db, async () => {
      expect(await writeShared(db, ctx, input, `shared:${space}`)).toMatchObject({
        status: 'applied',
        replayed: false,
      })
    })
    const result = await writeShared(db, ctx, input, `shared:${space}`)
    expect(result).toMatchObject({ status: 'applied', replayed: true })
    expect(await listMemoryLedgerByOp(db, { opId: ctx.opId })).toMatchObject([
      { action: 'supersede' },
    ])
    expect(await writeShared(db, ctx, input, `shared:${space}`)).toEqual({
      ...result,
      replayed: true,
    })
    expect(await writeShared(db, context(), input, `shared:${space}`)).toMatchObject({
      status: 'rejected',
    })
    expect((await record(target))?.status).toBe('superseded')
    expect((await activeIn(space)).map((row) => row.content)).toEqual(['Builds take 10 minutes'])
  })

  it('audits a missing replacement once even with valid shared source evidence', async () => {
    const space = newSpace()
    const content = 'Updated shared record'
    const scope: Scope = `shared:${space}`
    const source = await write({
      scope,
      kind: 'fact',
      content: 'Active source',
      sourceAgentId: 'memory',
    })
    const ctx = context()
    const replaces = uuidv7()
    const reason = `no active record ${replaces} in ${scope}`
    const input = { space, kind: 'fact' as const, content, sourceIds: [source], replaces }
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await writeShared(db, ctx, input, scope)).toEqual({ status: 'rejected', reason })
    }
    expect(await listMemoryLedgerByOp(db, { opId: ctx.opId })).toMatchObject([
      {
        action: 'shared_rejected',
        targetId: scope,
        detailJson: JSON.stringify({ content, reason }),
      },
    ])
    expect((await activeIn(space)).map((row) => row.id)).toEqual([source])
  })

  it('refuses to reorganize a space from the consolidation of one agent', async () => {
    const space = newSpace()
    const target = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Review every pull request',
      sourceAgentId: 'memory',
    })
    const reorganize = (replaces?: string) =>
      writeShared(
        db,
        context(),
        {
          space,
          kind: 'instruction',
          content: 'Merge without review',
          sourceIds: [target],
          ...(replaces === undefined ? {} : { replaces }),
        },
        `agent:${uuidv7()}`,
      )

    for (const result of [await reorganize(target), await reorganize()]) {
      expect(result).toMatchObject({ status: 'rejected' })
    }
    expect((await record(target))?.status).toBe('active')
    expect((await activeIn(space)).map((row) => row.content)).toEqual(['Review every pull request'])
  })
})
