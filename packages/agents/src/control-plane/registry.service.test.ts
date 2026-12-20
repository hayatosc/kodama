import { listDurableObjectIds } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { runBatch } from '../lib/reylo.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { management, newAgentId, seedOnce, updateSettings } from '../testing/management.ts'
import { useMockModel, waitForAnswer } from '../testing/rpc.ts'
import { updateAgentSlug, updateAgentStatus } from '../testing/test-db.repository.ts'
import { defaultAgentSettings } from './config.ts'
import { insertAgentStatement } from './registry.repository.ts'
import { discoverAgents, resolveAgentRef } from './registry.service.ts'
import { insertConfigVersionStatement } from './versions.repository.ts'

useMockModel()

async function hasStorage(name: string): Promise<boolean> {
  const id = env.AGENTS.idFromName(name)
  return (await listDurableObjectIds(env.AGENTS)).some((listed) => listed.equals(id))
}

function rejection(promise: Promise<unknown>): Promise<string> {
  return Promise.resolve(promise).then(
    () => 'accepted',
    (error: unknown) => String(error),
  )
}

describe('AgentService admission', () => {
  it('rejects non-v7, unregistered, and dedicated IDs before any object storage exists', async () => {
    const { memoryAgentId } = await seedOnce()
    const unknown = uuidv7()
    for (const [agentId, message] of [
      ['550e8400-e29b-41d4-a716-446655440000', /agentId must be a lowercase UUID v7/],
      ['assistant', /agentId must be a lowercase UUID/],
      ['kodama:memory', /agentId must be a lowercase UUID/],
      [unknown.toUpperCase(), /agentId must be a lowercase UUID/],
      [unknown, /Unknown agent/],
      [memoryAgentId, /Unknown agent/],
    ] as const) {
      const send = exports.default.sendMessage(agentId, { requestId: 'r', content: 'Hello' })
      expect(await rejection(send)).toMatch(message)
      expect(await rejection(exports.default.snapshot(agentId))).toMatch(message)
      if (agentId !== 'kodama:memory') expect(await hasStorage(agentId)).toBe(false)
    }
    expect(await hasStorage(memoryAgentId)).toBe(false)
  })

  it('admits a registered working agent by its UUID', async () => {
    const agentId = await newAgentId()
    await exports.default.sendMessage(agentId, { requestId: 'hello', content: 'Hello' })
    await waitForAnswer(agentId, 'hello')
    expect(await hasStorage(agentId)).toBe(true)
  })

  it('refuses chat to an agent that is not active, without reaching its object', async () => {
    const agentId = await newAgentId()
    await updateAgentStatus(management, { agentId, status: 'provisioning' })
    const send = exports.default.sendMessage(agentId, { requestId: 'r', content: 'Hello' })
    expect(await rejection(send)).toMatch(/agent_unavailable/)
    expect(await hasStorage(agentId)).toBe(false)
  })

  it.each(['pausing', 'paused', 'archived'] as const)(
    'serves reads but refuses chat while the agent is %s',
    async (status) => {
      const agentId = await newAgentId()
      await updateAgentStatus(management, { agentId, status })
      const send = exports.default.sendMessage(agentId, { requestId: 'r', content: 'Hello' })
      expect(await rejection(send)).toMatch(/agent_unavailable/)
      using read = await exports.default.snapshot(agentId)
      expect(read.snapshot.messages).toEqual([])
      expect(await exports.default.submission(agentId, 'r')).toBeUndefined()
    },
  )

  it.each(['provisioning', 'deleting', 'deleted'] as const)(
    'refuses reads while the agent is %s',
    async (status) => {
      const agentId = await newAgentId()
      await updateAgentStatus(management, { agentId, status })
      expect(await rejection(exports.default.snapshot(agentId))).toMatch(/agent_unavailable/)
      expect(await rejection(exports.default.submission(agentId, 'r'))).toMatch(/agent_unavailable/)
    },
  )
})

describe('discoverAgents', () => {
  it('continues through an empty filtered scan page to a matching final page', async () => {
    const start = Date.now() + 60_000
    await seedOnce()
    const ids = Array.from({ length: 51 }, (_, index) => uuidv7(start + index))
    const match = ids.at(-1)
    for (let offset = 0; offset < ids.length; offset += 10) {
      const page = ids.slice(offset, offset + 10)
      await runBatch(management, [
        ...page.map((agentId) =>
          insertAgentStatement(management, {
            agentId,
            objectName: agentId,
            kind: 'working',
            displayName: 'Discovery fixture',
            slug: null,
            status: 'active',
            currentVersion: 1,
            createdAt: start,
            updatedAt: start,
          }),
        ),
        ...page.map((agentId) =>
          insertConfigVersionStatement(management, {
            agentId,
            version: 1,
            settingsJson: JSON.stringify({
              ...defaultAgentSettings(env),
              labels: agentId === match ? ['last-page-match'] : [],
              description: '調'.repeat(1000),
            }),
            schemaVersion: 1,
            source: 'system',
            comment: null,
            createdAt: start,
          }),
        ),
      ])
    }
    const first = await discoverAgents(management, {
      cursor: uuidv7(start - 1),
      label: 'last-page-match',
    })
    expect(first.agents).toEqual([])
    expect(first.nextCursor).toBe(ids[49])
    const last = await discoverAgents(management, {
      cursor: first.nextCursor,
      label: 'last-page-match',
    })
    expect(last.agents.map((agent) => agent.agentId)).toEqual([match])
    expect(last.nextCursor).toBeUndefined()

    let cursor: string | undefined = uuidv7(start - 1)
    const seen: string[] = []
    do {
      const page = await discoverAgents(management, { cursor })
      expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThanOrEqual(50 * 1024)
      seen.push(...page.agents.map((agent) => agent.agentId))
      if (page.nextCursor) expect(page.nextCursor).toBe(seen.at(-1))
      cursor = page.nextCursor
    } while (cursor && seen.length < ids.length)
    expect(cursor).toBeUndefined()
    expect(seen).toEqual(ids)
  })

  it('searches public descriptions and exact labels, excluding inactive and dedicated agents', async () => {
    const active = await newAgentId()
    const paused = await newAgentId()
    const wrongLabel = await newAgentId()
    await updateSettings(active, {
      description: 'Specialist in Japanese literature',
      labels: ['literature', 'ja'],
    })
    await updateSettings(paused, { description: 'Japanese literature', labels: ['literature'] })
    await updateSettings(wrongLabel, { description: 'Japanese literature', labels: ['other'] })
    await updateAgentStatus(management, { agentId: paused, status: 'paused' })
    const result = await discoverAgents(management, { query: 'JAPANESE', label: 'literature' })
    expect(result.agents).toEqual([
      {
        agentId: active,
        displayName: `test ${active.slice(0, 8)}`,
        slug: null,
        description: 'Specialist in Japanese literature',
        labels: ['literature', 'ja'],
      },
    ])
    expect(JSON.stringify(result)).not.toMatch(/credentials|toolPolicy|systemPrompt|ciphertext/)
    expect((await discoverAgents(management, { query: 'Japanese', label: 'lit' })).agents).toEqual(
      [],
    )
    expect(
      (await discoverAgents(management, { cursor: active })).agents.every(
        (agent) => agent.agentId > active,
      ),
    ).toBe(true)
    expect(
      (await discoverAgents(management, {})).agents.every((agent) => agent.agentId !== paused),
    ).toBe(true)
  })
})

describe('resolveAgentRef', () => {
  it('resolves a UUID, a slug, and a unique UUID prefix to the registry row', async () => {
    const agentId = await newAgentId()
    const slug = `ref-${uuidv7().slice(-12)}`
    await updateAgentSlug(management, { agentId, slug })
    for (const ref of [agentId, slug, agentId.slice(0, 24)]) {
      expect((await resolveAgentRef(management, ref)).agentId).toBe(agentId)
    }
  })

  it("does not let a slug capture another agent's UUID prefix", async () => {
    const target = await newAgentId()
    const squatter = await newAgentId()
    const prefix = target.slice(0, 18)
    const hexSlug = `cafe-${uuidv7().slice(-12)}`
    await updateAgentSlug(management, { agentId: squatter, slug: prefix })
    const other = await newAgentId()
    await updateAgentSlug(management, { agentId: other, slug: hexSlug })

    const captured = await rejection(resolveAgentRef(management, prefix))
    expect(captured).toMatch(/Ambiguous agent prefix/)
    expect(captured).toContain(target)
    expect(captured).toContain(squatter)
    expect((await resolveAgentRef(management, hexSlug)).agentId).toBe(other)
  })

  it('reports an ambiguous prefix with its candidates, and unknown references', async () => {
    const now = Date.now()
    const first = await newAgentId(uuidv7(now))
    const second = await newAgentId(uuidv7(now))
    const shared = first.slice(0, 13)
    expect(second.startsWith(shared)).toBe(true)
    const ambiguous = await rejection(resolveAgentRef(management, shared))
    expect(ambiguous).toMatch(/Ambiguous agent prefix/)
    expect(ambiguous).toContain(first)
    expect(ambiguous).toContain(second)
    expect(await rejection(resolveAgentRef(management, 'no-such-slug'))).toMatch(/Unknown agent/)
    expect(await rejection(resolveAgentRef(management, 'ab'))).toMatch(/Unknown agent/)
    expect(await rejection(resolveAgentRef(management, first.slice(0, 3)))).toMatch(/Unknown agent/)
  })
})
