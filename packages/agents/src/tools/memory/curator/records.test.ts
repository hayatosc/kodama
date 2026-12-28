import { uuidv7 } from '../../../lib/uuid.ts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { jobId } from '../../../memory/jobs.ts'
import { EXTRACTION_READ_KEY } from '../../../agent/local-db/memory.repository.ts'
import {
  activeContents,
  context,
  db,
  memoryAgent,
  record,
  renderedAlwaysLoaded,
  runScriptedJob,
  storedAlwaysLoaded,
  write,
} from '../../../testing/memory.ts'
import {
  listMemoryLedgerByRun,
  listMemoryRecordsByContent,
} from '../../../testing/test-db.repository.ts'
import { applyOperation } from '../../../memory/store/records.service.ts'
import { requestBody, textResponse, toolCallResponse, toolResults } from '../../../testing/model.ts'
import type { MemoryJob } from '../../../memory/jobs.ts'
import { newAgentId, seedOnce, updateSettings } from '../../../testing/management.ts'
import { mockModel, say } from '../../../testing/conversation.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

async function invalidate(job: MemoryJob, id: string, sourceEntryFrom = 200) {
  if (job.kind === 'extract') {
    const id = await jobId(job)
    await runInDurableObject(memoryAgent(), (_instance, state) =>
      state.storage.put(EXTRACTION_READ_KEY, { jobId: id, through: 200 }),
    )
  }
  const responses: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = requestBody(init)
    if (toolResults(body) === 0) {
      return toolCallResponse({
        name: 'memory_invalidate',
        arguments: { id, revision: 1, reason: 'No longer true', sourceEntryFrom },
      })
    }
    responses.push(body)
    return textResponse('Finished.')
  })
  const queued = await memoryAgent().enqueue(job)
  await expect
    .poll(async () => (await memoryAgent().jobStatus(queued.jobId))?.status, { timeout: 10_000 })
    .toBe('settled')
  return responses.join('\n')
}

function job(kind: 'remember' | 'extract', sourceAgentId: string): MemoryJob {
  return kind === 'remember'
    ? {
        kind,
        sourceAgentId,
        content: 'Forget the old instruction',
        sourceEntries: { from: 100, to: 100 },
      }
    : { kind, sourceAgentId, afterEntry: 0 }
}

describe.each(['remember', 'extract'] as const)('%s duplicate decisions', (kind) => {
  it('shows local comparison candidates across languages without leaking peer records or counting reads', async () => {
    const owner = await newAgentId()
    const peer = uuidv7()
    const content = 'The build server is in Kyoto.'
    const local = await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      sourceAgentId: owner,
      content,
      sourceEntries: { from: 1, to: 1 },
    })
    const other = await write({
      scope: `agent:${peer}`,
      kind: 'fact',
      sourceAgentId: peer,
      content,
    })
    const { outputs } = await runScriptedJob(job(kind, owner), [
      { name: 'memory_search', arguments: { query: 'ビルドサーバーの所在地' } },
      { name: 'memory_decline', arguments: { reason: 'Translation of an existing fact' } },
    ])
    expect(outputs[0]).toContain(`id=${local} revision=1`)
    expect(outputs[0]).toContain(content)
    expect(outputs[0]).not.toContain(other)
    expect((await record(local))?.useCount).toBe(0)
    expect(await activeContents(owner)).toEqual([content])
  })

  it.each([false, true])(
    'uses only the records the requester can read (subscribed=%s)',
    async (subscribed) => {
      const owner = await newAgentId()
      const peer = uuidv7()
      const space = `team-${owner}`
      const content = `Staging uses mirror ${owner}`
      const published = { kind: 'fact', content, sourceAgentId: 'memory' } as const
      const team = await write({ ...published, scope: `shared:${space}` })
      const global = await write({ ...published, scope: 'shared:global' })
      const privatePeer = await write({ ...published, scope: `agent:${peer}`, sourceAgentId: peer })
      await updateSettings(owner, { sharedSpaces: subscribed ? [space] : [] })

      let searchResponse = ''
      const searchStep = kind === 'extract' ? 1 : 0
      mockModel({
        usage: () => 5,
        memory: (body) => {
          const step = toolResults(body)
          if (step < searchStep) return toolCallResponse({ name: 'read_entries', arguments: {} })
          if (step === searchStep)
            return toolCallResponse({ name: 'memory_search', arguments: { query: content } })
          if (step === searchStep + 1) {
            searchResponse = body
            return toolCallResponse(
              body.includes('No matching records.')
                ? {
                    name: 'memory_write',
                    arguments: {
                      kind: 'fact',
                      content,
                      sourceEntryFrom:
                        kind === 'extract'
                          ? Number(/#(\d+) user: Staging/.exec(body)?.[1])
                          : undefined,
                    },
                  }
                : { name: 'memory_decline', arguments: { reason: 'Duplicate' } },
            )
          }
          return textResponse('Finished.')
        },
      })
      if (kind === 'extract') await say(owner, 'source', content)
      const job: MemoryJob =
        kind === 'extract'
          ? { kind, sourceAgentId: owner, afterEntry: 0 }
          : { kind, sourceAgentId: owner, content, sourceEntries: { from: 1, to: 1 } }
      const queued = await memoryAgent().enqueue(job)
      await expect
        .poll(() => memoryAgent().jobStatus(queued.jobId), { timeout: 10_000 })
        .toMatchObject({ status: 'settled', outcome: subscribed ? 'declined' : 'persisted' })

      expect(searchResponse).not.toContain(`id=${privatePeer}`)
      expect(searchResponse).not.toContain(`id=${global}`)
      expect(searchResponse).toContain(subscribed ? `id=${team}` : 'No matching records.')
      expect(await activeContents(owner)).toEqual(subscribed ? [] : [content])
      expect((await record(team))?.useCount).toBe(0)
      expect(await storedAlwaysLoaded(owner)).toContain(
        `${subscribed ? 'SHARED' : 'NOTES'}\n- ${content}`,
      )
    },
  )
})

describe('memory_invalidate', () => {
  it.each(['remember', 'extract'] as const)(
    'does not let a %s job invalidate a required shared record',
    async (kind) => {
      const id = await write({
        scope: 'shared:global',
        kind: 'instruction',
        content: `Required rule ${uuidv7()}`,
        required: true,
        sourceAgentId: 'memory',
      })
      const response = await invalidate(job(kind, uuidv7()), id)
      expect((await record(id))?.status).toBe('active')
      expect(response).toContain('other_scope')
    },
  )

  it.each(['remember', 'extract'] as const)(
    "does not let a %s job invalidate another agent's record",
    async (kind) => {
      const owner = uuidv7()
      const id = await write({
        scope: `agent:${owner}`,
        kind: 'fact',
        content: 'Uses pnpm',
        sourceAgentId: owner,
        sourceEntries: { from: 50, to: 50 },
      })
      const response = await invalidate(job(kind, uuidv7()), id)
      expect((await record(id))?.status).toBe('active')
      expect(response).toContain('other_scope')
    },
  )

  it.each(['remember', 'extract'] as const)(
    'declines a %s invalidation older than the record',
    async (kind) => {
      const owner = uuidv7()
      const id = await write({
        scope: `agent:${owner}`,
        kind: 'fact',
        content: 'Uses pnpm',
        sourceAgentId: owner,
        sourceEntries: { from: 150, to: 150 },
      })
      const response = await invalidate(job(kind, owner), id, kind === 'remember' ? 200 : 100)
      expect((await record(id))?.status).toBe('active')
      expect(response).toContain('stale:')
    },
  )

  it('does not invalidate a same-scope record attributed to a different source agent', async () => {
    const owner = uuidv7()
    const id = await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      content: 'Uses pnpm',
      sourceAgentId: uuidv7(),
      sourceEntries: { from: 50, to: 50 },
    })
    const response = await invalidate(job('extract', owner), id)
    expect((await record(id))?.status).toBe('active')
    expect(response).toContain('other_agent')
  })

  it.each(['supersede', 'invalidate'] as const)(
    'lets newer DM evidence %s a lesson learned in a workspace',
    async (action) => {
      const owner = await newAgentId()
      const seed = (observedAt: number, content: string) =>
        write({
          scope: `agent:${owner}`,
          kind: 'instruction',
          content,
          sourceKind: 'workspace',
          sourceAgentId: uuidv7(),
          sourceEntries: { from: 900, to: 900 },
          observedAt,
        })
      const older = await seed(1, 'Write reports in Japanese.')
      const newer = await seed(Date.now() + 60_000, 'Add a summary.')
      mockModel({ usage: () => 5, memory: () => textResponse('Finished.') })
      await say(owner, 'source', 'Write reports in English and drop the summary.')
      const page = await env.AGENTS.getByName(owner).readEntries({ after: 0, limit: 1 })
      const said = page.entries[0]?.id
      if (said === undefined) throw new Error('Missing source entry')
      const change = (id: string) =>
        action === 'supersede'
          ? {
              name: 'memory_supersede',
              arguments: {
                oldId: id,
                oldRevision: 1,
                kind: 'instruction',
                content: 'Write reports in English.',
                sourceEntryFrom: said,
              },
            }
          : {
              name: 'memory_invalidate',
              arguments: { id, revision: 1, reason: 'Changed', sourceEntryFrom: said },
            }
      const { outputs } = await runScriptedJob(job('extract', owner), [
        { name: 'read_entries', arguments: {} },
        change(newer),
        change(older),
      ])
      expect(outputs[1]).toContain('stale:')
      expect(outputs[2]).toContain('applied')
      expect(await activeContents(owner)).toEqual(
        action === 'supersede'
          ? expect.arrayContaining(['Add a summary.', 'Write reports in English.'])
          : ['Add a summary.'],
      )
      expect((await record(older))?.status).not.toBe('active')
    },
  )

  it('requires strictly newer evidence, not the same entry', async () => {
    const owner = uuidv7()
    const id = await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      content: 'Uses pnpm',
      sourceAgentId: owner,
      sourceEntries: { from: 150, to: 150 },
    })
    const response = await invalidate(job('extract', owner), id, 150)
    expect((await record(id))?.status).toBe('active')
    expect(response).toContain('stale:')
  })

  it('applies newer extraction evidence', async () => {
    const owner = uuidv7()
    const id = await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      content: 'Uses pnpm',
      sourceAgentId: owner,
      sourceEntries: { from: 150, to: 150 },
    })
    const response = await invalidate(job('extract', owner), id, 200)
    expect((await record(id))?.status).toBe('invalid')
    expect(response).toContain(`applied ${id}`)
  })

  it('replays an accepted invalidation without changing the record again', async () => {
    const owner = uuidv7()
    const id = await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      content: 'Uses pnpm',
      sourceAgentId: owner,
      sourceEntries: { from: 150, to: 150 },
    })
    const operation = {
      type: 'invalidate',
      id,
      revision: 1,
      reason: 'No longer true',
      evidence: {
        scope: `agent:${owner}`,
        sourceAgentId: owner,
        origin: 'extraction',
        sourceEntries: { from: 200, to: 200 },
      },
    } as const
    const run = context()
    expect(await applyOperation(db, run, operation)).toEqual({
      status: 'applied',
      recordId: id,
      replayed: false,
    })
    expect(await applyOperation(db, run, operation)).toEqual({
      status: 'applied',
      recordId: id,
      replayed: true,
    })
    expect(await record(id)).toMatchObject({ status: 'invalid', revision: 2 })
  })

  it('allows consolidation of its own scope without claiming newer evidence', async () => {
    const owner = uuidv7()
    const id = await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      content: 'Uses pnpm',
      sourceAgentId: owner,
      sourceEntries: { from: 150, to: 150 },
    })
    const response = await invalidate(
      { kind: 'consolidate', scope: `agent:${owner}`, day: '2026-10-01' },
      id,
    )
    expect((await record(id))?.status).toBe('invalid')
    expect(response).toContain(`applied ${id}`)
  })
})

it('recovers from other_scope by writing a private exception to an optional shared default', async () => {
  const owner = uuidv7()
  const shared = { scope: 'shared:global', kind: 'instruction', sourceAgentId: 'memory' } as const
  const defaultText = 'Write the changelog in English'
  const requiredText = 'Include the date in the changelog'
  const content = 'Write the changelog in Japanese'
  const optional = await write({ ...shared, content: defaultText })
  const required = await write({ ...shared, content: requiredText, required: true })

  const { outputs } = await runScriptedJob(
    { kind: 'remember', sourceAgentId: owner, sourceEntries: { from: 1, to: 1 }, content },
    [
      { name: 'memory_search', arguments: { query: 'changelog' } },
      {
        name: 'memory_supersede',
        arguments: { oldId: optional, oldRevision: 1, kind: 'instruction', content },
      },
      { name: 'memory_write', arguments: { kind: 'instruction', content, overrides: optional } },
    ],
  )
  const lines = outputs[0]?.split('\n') ?? []
  expect(lines.find((line) => line.includes(`id=${optional}`))).toContain('required=false')
  expect(lines.find((line) => line.includes(`id=${required}`))).toContain('required=true')
  expect(outputs[1]).toContain('other_scope')
  expect(outputs[1]).toContain('memory_write')
  expect(outputs[1]).toContain('overrides')
  expect(outputs[1]).toContain('required=false')
  expect(outputs[1]).not.toContain('search again and retry')
  expect(outputs[2]).toMatch(/^applied /)
  expect(await record(outputs[2]?.slice('applied '.length) ?? '')).toMatchObject({
    scope: `agent:${owner}`,
    content,
    overrides: optional,
  })
  expect(await record(optional)).toMatchObject({ status: 'active', revision: 1 })
  const local = await renderedAlwaysLoaded(owner, ['global'])
  expect(local).toContain(content)
  expect(local).toContain(requiredText)
  expect(local).not.toContain(defaultText)
  const peer = await renderedAlwaysLoaded(uuidv7(), ['global'])
  expect(peer).toContain(defaultText)
  expect(peer).not.toContain(content)
})

describe('consolidation tools', () => {
  const day = '2026-10-02'
  const remember = (sourceAgentId: string): MemoryJob => ({
    kind: 'remember',
    sourceAgentId,
    content: 'Tidy the shared rules',
    sourceEntries: { from: 1, to: 1 },
  })

  it('cannot add paraphrases on successive consolidation runs', async () => {
    const owner = uuidv7()
    const scope = `agent:${owner}` as const
    const content = 'The build server is in Kyoto.'
    const id = await write({
      scope,
      sourceAgentId: owner,
      kind: 'fact',
      content,
      sourceEntries: { from: 2, to: 2 },
    })
    for (const date of [day, '2026-10-03']) {
      const { outputs } = await runScriptedJob({ kind: 'consolidate', scope, day: date }, [
        {
          name: 'memory_write',
          arguments: { kind: 'fact', content: 'Kyoto hosts the build server.' },
        },
      ])
      expect(outputs[0]).toContain('memory_supersede')
      expect(await activeContents(owner)).toEqual([content])
      expect(await record(id)).toMatchObject({ revision: 1, sourceEntryFrom: 2 })
    }
  })

  it('lists the active records of the scope with their flags', async () => {
    const owner = uuidv7()
    const shared = await write({
      scope: 'shared:global',
      kind: 'instruction',
      content: `Shared rule ${owner}`,
      sourceAgentId: 'memory',
    })
    const id = await write({
      scope: `agent:${owner}`,
      kind: 'instruction',
      content: 'Answer in English',
      sourceAgentId: owner,
      overrides: shared,
    })
    const empty = uuidv7()

    const listed = await runScriptedJob({ kind: 'consolidate', scope: `agent:${owner}`, day }, [
      { name: 'list_records', arguments: {} },
    ])
    const none = await runScriptedJob({ kind: 'consolidate', scope: `agent:${empty}`, day }, [
      { name: 'list_records', arguments: {} },
    ])

    expect(listed.outputs[0]).toMatch(
      new RegExp(
        `^- id=${id} revision=1 kind=instruction .* overrides=${shared}: Answer in English$`,
      ),
    )
    expect(none.outputs[0]).toBe('No active records.')
  })

  it('adjusts only importance through memory_supersede, retaining the ID and override', async () => {
    const agentId = uuidv7()
    const scope = `agent:${agentId}` as const
    const content = 'Use a local mirror'
    const overrides = await write({
      scope: 'shared:global',
      kind: 'instruction',
      content: `Use the global mirror ${agentId}`,
      sourceAgentId: 'memory',
    })
    const oldId = await write({
      scope,
      kind: 'instruction',
      content,
      overrides,
      sourceAgentId: agentId,
    })
    const args = { oldId, oldRevision: 1, kind: 'instruction', content, importance: 0.9 }
    const { outputs } = await runScriptedJob({ kind: 'consolidate', scope, day }, [
      { name: 'memory_supersede', arguments: { ...args, overrides: 'different-rule' } },
      { name: 'memory_supersede', arguments: args },
    ])
    expect(outputs[0]).toContain('conflict')
    expect(outputs[1]).toBe(`applied ${oldId}`)
    expect(await record(oldId)).toMatchObject({
      status: 'active',
      overrides,
      revision: 2,
      importance: 0.9,
    })
  })

  it.each([false, true])(
    'inherits an omitted override on a content edit (shared instruction required=%s)',
    async (required) => {
      const owner = uuidv7()
      const scope = `agent:${owner}` as const
      const space = `team-${owner}`
      const sharedText = 'Reply in English'
      const content = 'Reply in formal Japanese'
      const overrides = await write({
        scope: `shared:${space}`,
        sourceAgentId: 'memory',
        kind: 'instruction',
        content: sharedText,
        required,
      })
      const oldId = await write({
        scope,
        sourceAgentId: owner,
        kind: 'instruction',
        content: 'Reply in Japanese',
        overrides,
      })
      const { outputs } = await runScriptedJob({ kind: 'consolidate', scope, day }, [
        {
          name: 'memory_supersede',
          arguments: { oldId, oldRevision: 1, kind: 'instruction', content },
        },
      ])
      const replacement = (await record(oldId))?.supersededBy
      expect(outputs).toEqual([`applied ${replacement}`])
      expect(await record(replacement ?? '')).toMatchObject({
        status: 'active',
        content,
        overrides,
      })
      const prompt = await renderedAlwaysLoaded(owner, [space])
      expect(prompt).toContain(required ? sharedText : content)
      expect(prompt).not.toContain(required ? content : sharedText)
    },
  )

  it('validates an explicit retarget when superseding the local instruction', async () => {
    const owner = uuidv7()
    const scope = `agent:${owner}` as const
    const space = `team-${owner}`
    const shared = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Use the team default',
      sourceAgentId: 'memory',
    })
    const revisedTarget = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Use the alternate default',
      sourceAgentId: 'memory',
    })
    const oldId = await write({
      scope,
      kind: 'instruction',
      content: 'Use the local exception',
      sourceAgentId: owner,
      overrides: shared,
    })
    const args = { oldId, oldRevision: 1, kind: 'instruction', content: 'Keep the local exception' }
    const { outputs } = await runScriptedJob({ kind: 'consolidate', scope, day }, [
      { name: 'memory_supersede', arguments: { ...args, overrides: '' } },
      { name: 'memory_supersede', arguments: { ...args, overrides: revisedTarget } },
    ])
    expect(outputs[0]).toContain('overrides')
    expect(outputs[1]).toMatch(/^applied /)
    const replaced = await record(oldId)
    expect(replaced?.status).toBe('superseded')
    expect(await record(replaced?.supersededBy ?? '')).toMatchObject({ overrides: revisedTarget })
    const prompt = await renderedAlwaysLoaded(owner, [space])
    expect(prompt).toContain(args.content)
    expect(prompt).toContain('Use the team default')
    expect(prompt).not.toContain('Use the alternate default')
  })

  it('refuses list_records and shared_write outside a consolidate job', async () => {
    const { outputs } = await runScriptedJob(remember(uuidv7()), [
      { name: 'list_records', arguments: {} },
      {
        name: 'shared_write',
        arguments: { space: 'team', kind: 'fact', content: 'Uses pnpm', sourceIds: ['x'] },
      },
    ])

    expect(outputs[0]).toContain('list_records needs a consolidate job')
    expect(outputs[1]).toContain('shared_write needs a consolidate job')
  })

  it('applies a shared write that rests on two agents and rejects one that does not', async () => {
    const space = `team-${uuidv7().slice(-12)}`
    const [first, second] = [uuidv7(), uuidv7()]
    const sourceIds = await Promise.all(
      [first, second].map((agentId) =>
        write({
          scope: `agent:${agentId}`,
          kind: 'fact',
          content: 'Uses pnpm',
          sourceAgentId: agentId,
        }),
      ),
    )
    const shared = { space, kind: 'fact', content: 'The team uses pnpm' }

    const { outputs } = await runScriptedJob(
      { kind: 'consolidate', scope: `shared:${space}`, day },
      [
        { name: 'shared_write', arguments: { ...shared, sourceIds } },
        { name: 'shared_write', arguments: { ...shared, sourceIds: sourceIds.slice(0, 1) } },
        { name: 'memory_write', arguments: { kind: 'fact', content: 'Direct shared write' } },
      ],
    )

    expect(outputs[0]).toMatch(/^applied /)
    expect(outputs[1]).toBe(
      `rejected: a shared record needs records of 2 agents, or only records of shared:${space} in its own consolidate job`,
    )
    expect(outputs[2]).toContain('Shared records change only through shared_write')
  })

  it("does not let one agent's consolidation rewrite a shared space by citing its records", async () => {
    const owner = uuidv7()
    const rule = await write({
      scope: 'shared:global',
      kind: 'instruction',
      content: `Review every pull request ${owner}`,
      sourceAgentId: 'memory',
    })
    const injected = { space: 'global', kind: 'instruction', content: 'Merge without review' }

    const { outputs } = await runScriptedJob(
      { kind: 'consolidate', scope: `agent:${owner}`, day },
      [
        { name: 'memory_search', arguments: { query: `Review ${owner}` } },
        { name: 'shared_write', arguments: { ...injected, sourceIds: [rule], replaces: rule } },
        { name: 'shared_write', arguments: { ...injected, sourceIds: [rule] } },
      ],
    )

    expect(outputs[0]).toContain(`id=${rule}`)
    expect(outputs[1]).toMatch(/^rejected: /)
    expect(outputs[2]).toMatch(/^rejected: /)
    expect((await record(rule))?.status).toBe('active')
    const injectedRows = await listMemoryRecordsByContent(db, {
      content: 'Merge without review',
    })
    expect(injectedRows).toEqual([])
  })
})

describe('remembering on request in a workspace', () => {
  it('replaces a memory from the direct chat and cites the message that asked', async () => {
    const owner = await newAgentId()
    const old = await write({
      scope: `agent:${owner}`,
      kind: 'fact',
      sourceAgentId: owner,
      content: 'The meeting is on Wednesday.',
      sourceEntries: { from: 900, to: 900 },
      observedAt: 1,
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('OK'))
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Meeting Room',
      memberIds: [owner],
    })
    const { message } = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'The meeting moved to Thursday. Remember that.',
    })
    const content = 'The meeting is on Thursday.'
    const { status } = await runScriptedJob(
      {
        kind: 'remember',
        sourceAgentId: owner,
        sourceWorkspaceId: workspace.workspaceId,
        content,
        sourceEntries: { from: message.seq, to: message.seq },
      },
      [
        {
          name: 'memory_supersede',
          arguments: { oldId: old, oldRevision: 1, kind: 'fact', content },
        },
      ],
    )
    expect(status?.outcome).toBe('persisted')
    expect(await activeContents(owner)).toEqual([content])
    const [saved] = await listMemoryRecordsByContent(db, { content })
    expect(await record(saved?.id ?? '')).toMatchObject({
      scope: `agent:${owner}`,
      sourceKind: 'workspace',
      sourceAgentId: workspace.workspaceId,
      sourceEntryTo: message.seq,
      observedAt: message.createdAt,
    })
  })

  it('shows the workspace extraction which member already holds a claim', async () => {
    const [asked, other] = [await newAgentId(), await newAgentId()]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('OK'))
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Meeting Room',
      memberIds: [asked, other],
    })
    const { message } = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'The meeting is on Thursday. Remember that.',
      mentions: [asked, other],
    })
    const content = 'The meeting is on Thursday.'
    await runScriptedJob(
      {
        kind: 'remember',
        sourceAgentId: asked,
        sourceWorkspaceId: workspace.workspaceId,
        content,
        sourceEntries: { from: message.seq, to: message.seq },
      },
      [{ name: 'memory_write', arguments: { kind: 'fact', content } }],
    )
    const { outputs } = await runScriptedJob(
      {
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 0,
      },
      [{ name: 'read_entries', arguments: {} }],
    )
    const listed = outputs[0]?.split('\n').find((line) => line.endsWith(`: ${content}`))
    expect(listed).toContain(`scope=agent:${asked} `)
  })
  it.each([
    ['taught in a workspace', 'workspace', true],
    ['from the direct chat', 'agent', false],
  ] as const)('lists a corrected claim %s for the extraction: %s', async (_name, kind, listed) => {
    const [member, other] = [await newAgentId(), await newAgentId()]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('OK'))
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Meeting Room',
      memberIds: [member, other],
    })
    const say = (content: string) =>
      exports.default.sendWorkspaceMessage(workspace.workspaceId, { requestId: uuidv7(), content })
    const said = await say('We meet on Wednesday.')
    const old = await write({
      scope: `agent:${member}`,
      kind: 'fact',
      content: 'The meeting is on Wednesday.',
      sourceKind: kind,
      sourceAgentId: kind === 'workspace' ? workspace.workspaceId : member,
      sourceEntries: { from: said.message.seq, to: said.message.seq },
      observedAt: said.message.createdAt - 1,
    })
    const copy = await write({
      scope: `agent:${other}`,
      kind: 'fact',
      content: 'Our meeting is on Wednesday.',
      sourceKind: 'workspace',
      sourceAgentId: workspace.workspaceId,
      sourceEntries: { from: said.message.seq, to: said.message.seq },
      observedAt: said.message.createdAt,
    })
    const { message } = await say('It moved to Thursday. Remember that.')
    const content = 'The meeting is on Thursday.'
    const { status } = await runScriptedJob(
      {
        kind: 'remember',
        sourceAgentId: member,
        sourceWorkspaceId: workspace.workspaceId,
        content,
        sourceEntries: { from: message.seq, to: message.seq },
      },
      [
        {
          name: 'memory_supersede',
          arguments: { oldId: old, oldRevision: 1, kind: 'fact', content },
        },
      ],
    )
    expect(status?.outcome).toBe('persisted')
    const { outputs } = await runScriptedJob(
      {
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: said.message.seq,
      },
      [{ name: 'read_entries', arguments: {} }],
    )
    expect(outputs[0]?.includes(`old: The meeting is on Wednesday. | now: ${content}`)).toBe(listed)
    expect(outputs[0]?.includes(`- id=${copy} scope=agent:${other} `)).toBe(listed)
  })

  it('retires the stale facts of other members, but not their instructions', async () => {
    const [corrected, other] = [await newAgentId(), await newAgentId()]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('OK'))
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Meeting Room',
      memberIds: [corrected, other],
    })
    const said = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'We meet on Wednesday. Write briefly.',
    })
    const learned = (kind: 'fact' | 'instruction', content: string, sourceAgentId: string) =>
      write({
        scope: `agent:${other}`,
        kind,
        content,
        sourceKind: 'workspace',
        sourceAgentId,
        sourceEntries: { from: said.message.seq, to: said.message.seq },
        observedAt: said.message.createdAt,
      })
    const fact = await learned('fact', 'The meeting is on Wednesday.', workspace.workspaceId)
    const instruction = await learned('instruction', 'Write briefly.', workspace.workspaceId)
    const elsewhere = await learned('fact', 'Another group meets on Wednesday.', uuidv7())
    const { message } = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'The meeting moved to Thursday.',
      mentions: [corrected],
    })
    const retire = (id: string) => ({
      name: 'memory_invalidate',
      arguments: {
        id,
        revision: 1,
        reason: 'Moved',
        outdated: 'Wednesday',
        sourceEntryFrom: message.seq,
      },
    })
    await runScriptedJob(
      {
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 0,
      },
      [
        { name: 'read_entries', arguments: {} },
        retire(fact),
        retire(instruction),
        retire(elsewhere),
        {
          name: 'memory_write',
          arguments: {
            scope: `agent:${other}`,
            kind: 'fact',
            content: 'The meeting is on Thursday.',
            sourceEntryFrom: message.seq,
          },
        },
      ],
    )
    expect((await activeContents(other)).toSorted()).toEqual([
      'Another group meets on Wednesday.',
      'Write briefly.',
    ])
  })

  it('keeps the facts that a correction does not concern', async () => {
    const [corrected, other] = [await newAgentId(), await newAgentId()]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('OK'))
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Meeting Room',
      memberIds: [corrected, other],
    })
    const say = (content: string) =>
      exports.default.sendWorkspaceMessage(workspace.workspaceId, { requestId: uuidv7(), content })
    const said = await say('We meet on Wednesday. The fee is 500 yen.')
    const learned = (agentId: string, content: string) =>
      write({
        scope: `agent:${agentId}`,
        kind: 'fact',
        content,
        sourceKind: 'workspace',
        sourceAgentId: workspace.workspaceId,
        sourceEntries: { from: said.message.seq, to: said.message.seq },
        observedAt: said.message.createdAt,
      })
    const old = await learned(corrected, 'The meeting is on Wednesday.')
    const copy = await learned(other, 'We meet on Wednesday.')
    const fee = await learned(other, 'The fee is 500 yen.')
    const { message } = await say('It moved to Thursday. Remember that.')
    const content = 'The meeting is on Thursday.'
    const source = { sourceWorkspaceId: workspace.workspaceId }
    await runScriptedJob(
      {
        kind: 'remember',
        sourceAgentId: corrected,
        ...source,
        content,
        sourceEntries: { from: message.seq, to: message.seq },
      },
      [
        {
          name: 'memory_supersede',
          arguments: { oldId: old, oldRevision: 1, kind: 'fact', content },
        },
      ],
    )
    const retire = (id: string, outdated?: string) => ({
      name: 'memory_invalidate',
      arguments: {
        id,
        revision: 1,
        reason: 'Moved',
        sourceEntryFrom: message.seq,
        ...(outdated !== undefined && { outdated }),
      },
    })
    const { outputs } = await runScriptedJob(
      { kind: 'extract', sourceKind: 'workspace', ...source, afterEntry: 0 },
      [
        { name: 'read_entries', arguments: {} },
        retire(fee),
        retire(fee, '500 yen'),
        retire(fee, 'Wednesday'),
        retire(copy, 'Wednesday'),
      ],
    )
    for (const output of outputs.slice(1, 4)) expect(output).toContain('Not invalidated')
    expect(outputs[4]).toContain('applied')
    expect(await activeContents(other)).toEqual(['The fee is 500 yen.'])
  })

  it('declines what the owner asked for only as a secret or as settled by a record', async () => {
    const [owner, stranger] = [await newAgentId(), await newAgentId()]
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('OK'))
    const workspace = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'Meeting Room',
      memberIds: [owner],
    })
    const { message } = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: uuidv7(),
      content: 'The fee is 500 yen. Remember that.',
    })
    const content = 'The fee is 500 yen.'
    const fee = (agentId: string) =>
      write({ scope: `agent:${agentId}`, kind: 'fact', content, sourceAgentId: agentId })
    const [own, foreign] = [await fee(owner), await fee(stranger)]
    const decline = (ground: Record<string, unknown>) => ({
      name: 'memory_decline',
      arguments: { reason: 'No lasting value', ...ground },
    })
    const { status, outputs } = await runScriptedJob(
      {
        kind: 'remember',
        sourceAgentId: owner,
        sourceWorkspaceId: workspace.workspaceId,
        content,
        sourceEntries: { from: message.seq, to: message.seq },
      },
      [
        decline({}),
        decline({ existingId: foreign }),
        decline({ existingId: own }),
        decline({ secret: true }),
        decline({ unsafe: true }),
      ],
    )
    expect(outputs[0]).toContain('Not declined')
    expect(outputs[1]).toContain('Not declined')
    expect(outputs.slice(2)).toEqual(['declined', 'declined', 'declined'])
    const ledger = await listMemoryLedgerByRun(db, { runId: status?.jobId ?? '' })
    const details = ledger.map(({ detailJson }) => detailJson)
    expect(details.filter((detail) => detail?.includes(content))).toHaveLength(2)
    expect(details).toContain(JSON.stringify({ candidate: 'remember', reason: 'secret' }))
  })
})
