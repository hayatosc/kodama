import { exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../lib/uuid.ts'
import { agentService, management, seedOnce } from '../testing/management.ts'
import { auditByOpId } from './audit.service.ts'
import {
  ensureMainAgent,
  isMainAgent,
  mainAgentRow,
  mainAgentState,
  resolveMainAgent,
  setMainAgent,
} from './main-agent.repository.ts'

beforeAll(seedOnce)

async function newAgent(displayName: string, slug?: string) {
  return agentService().createAgent({
    requestId: uuidv7(),
    displayName,
    ...(slug === undefined ? {} : { slug }),
  })
}

describe('main agent identity', () => {
  it('bootstraps a legacy installation from the seed audit target', async () => {
    const seedAudit = await auditByOpId(management, 'agent.create:installation:seed')
    if (seedAudit === undefined) throw new Error('Missing seed audit')
    await management.prepare('DELETE FROM main_agent').run()
    expect(await mainAgentRow(management)).toBeUndefined()
    expect(await ensureMainAgent(management, Date.now())).toBe(seedAudit.targetId)
    expect(await resolveMainAgent(management, Date.now())).toBe(seedAudit.targetId)
  })

  it('survives rename, re-seed, pause and archive without granting slug authority', async () => {
    const main = await ensureMainAgent(management, Date.now())
    if (main === undefined) throw new Error('Missing main')
    const original = await agentService().getAgent(main)
    await agentService().renameAgent(main, {
      displayName: 'Renamed Main',
      ...(original.slug === undefined ? {} : { slug: null }),
    })
    const created = await newAgent('Assistant Impostor', 'assistant')
    expect(await resolveMainAgent(management, Date.now())).toBe(main)
    expect(created.slug).toBe('assistant')
    const listed = await exports.default.listAgents()
    expect(listed.find((agent) => agent.agentId === main)?.main).toBe(true)
    expect(listed.find((agent) => agent.agentId === created.agentId)?.main).toBe(false)
    await agentService().seed()
    expect(
      (await exports.default.listAgents()).filter((agent) => agent.slug === 'assistant'),
    ).toHaveLength(1)
    expect(await isMainAgent(management, main, Date.now())).toBe(true)
    await agentService().pauseAgent(main)
    expect(await resolveMainAgent(management, Date.now())).toBe(main)
    expect(await isMainAgent(management, main, Date.now())).toBe(false)
    await agentService().resumeAgent(main)
    await agentService().archiveAgent(main)
    expect(await resolveMainAgent(management, Date.now())).toBe(main)
    expect(await isMainAgent(management, main, Date.now())).toBe(false)
    await agentService().restoreAgent(main)
  })

  it('handles explicit reassignment, concurrent updates and deletion without fallback', async () => {
    const main = await ensureMainAgent(management, Date.now())
    if (main === undefined) throw new Error('Missing main')
    const first = await newAgent('First Candidate')
    const second = await newAgent('Second Candidate')
    const initial = await mainAgentState(management, Date.now())
    const firstSet = await setMainAgent(
      management,
      { agentId: first.agentId, expectedAgentId: main, expectedGeneration: initial.generation },
      1,
    )
    expect(firstSet).toMatchObject({ status: 'applied', agentId: first.agentId })
    const afterFirst = firstSet.generation
    const audited = await auditByOpId(management, `agent.main:${first.agentId}:${afterFirst}`)
    expect(audited).toMatchObject({ action: 'agent.main', targetId: first.agentId })
    expect(
      await setMainAgent(
        management,
        { agentId: second.agentId, expectedAgentId: main, expectedGeneration: initial.generation },
        2,
      ),
    ).toMatchObject({ status: 'conflict', agentId: first.agentId })
    const [left, right] = await Promise.all([
      setMainAgent(
        management,
        { agentId: second.agentId, expectedAgentId: first.agentId, expectedGeneration: afterFirst },
        3,
      ),
      setMainAgent(
        management,
        { agentId: main, expectedAgentId: first.agentId, expectedGeneration: afterFirst },
        4,
      ),
    ])
    expect([left.status, right.status].toSorted()).toEqual(['applied', 'conflict'])
    const winner = left.status === 'applied' ? second.agentId : main
    const winnerGeneration = Math.max(left.generation, right.generation)
    const loser = winner === main ? second.agentId : main
    expect(await auditByOpId(management, `agent.main:${winner}:${winnerGeneration}`)).toBeDefined()
    expect(await auditByOpId(management, `agent.main:${loser}:${winnerGeneration}`)).toBeUndefined()
    expect(
      await setMainAgent(management, { agentId: first.agentId, expectedGeneration: afterFirst }, 5),
    ).toMatchObject({ status: 'conflict' })
    await agentService().deleteAgent(winner)
    expect(await resolveMainAgent(management, Date.now())).toBeUndefined()
    const listed = await exports.default.listAgents()
    expect(listed.some((agent) => agent.main === true)).toBe(false)
    const replacement = await setMainAgent(
      management,
      {
        agentId: first.agentId,
        expectedAgentId: winner,
        expectedGeneration: winnerGeneration,
      },
      6,
    )
    expect(replacement).toMatchObject({ status: 'applied', agentId: first.agentId })
  })
})
