/**
 * Skill writes, reads and retention preserve explicit user and memory-agent decisions.
 *
 * @module
 */
import { uuidv7 } from '../../lib/uuid.ts'
import { env, exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { openLocalDb } from '../../agent/local-db/local.ts'
import {
  refreshAlwaysLoaded,
  refreshAlwaysLoadedIfChanged,
  REVISION_CHECK_INTERVAL_MS,
  storedSkills,
} from '../working/always-loaded.service.ts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { MEMORY_AGENT_NAME } from '../jobs.ts'
import { listMemoryLedgerByOp, updateSkillLastUsedAt } from '../../testing/test-db.repository.ts'
import {
  curateSkills,
  readSkill,
  setSkillStatus,
  useSkill,
  visibleSkills,
  writeSkill,
} from './skills.service.ts'
import { SKILL_LIST_LIMIT } from '../skills.ts'
import type { SkillWrite } from '../skills.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolResults,
} from '../../testing/model.ts'
import { context, db } from '../../testing/memory.ts'
import { memoryRevisions } from './records.repository.ts'
import * as skillsRepository from './skills.repository.ts'
import { purgeAgentMemoryBatch } from './purge.repository.ts'
import { jobOutcome } from './job-results.repository.ts'
import { appliedResult } from './statements.repository.ts'
// Load the provider before RPC calls so Vite's module fetch is outside a short-lived DO request.
import '@earendil-works/pi-ai/api/openai-responses'
import { newAgentId, seedOnce } from '../../testing/management.ts'

// The memory agent needs the seeded installation and its credentials.
beforeAll(seedOnce)

const DAY = 24 * 60 * 60 * 1000

afterEach(() => vi.restoreAllMocks())

function skill(agentId: string, name: string, body: string): SkillWrite {
  return { agentId, name, description: `How to ${name}`, body, evidence: 'entries 4-9' }
}

async function create(agentId: string, name: string, body: string): Promise<void> {
  expect((await writeSkill(db, context(), skill(agentId, name, body))).status).toBe('applied')
}

describe('writing skills', () => {
  it('creates a skill, updates it only at the revision read, and applies a repeat once', async () => {
    const agentId = await newAgentId()
    const created = context()
    await writeSkill(db, created, skill(agentId, 'deploy', 'Run deploy.'))
    const repeat = await writeSkill(db, created, skill(agentId, 'deploy', 'Run deploy.'))

    const stale = await writeSkill(db, context(), {
      ...skill(agentId, 'deploy', 'Old view.'),
      revision: 7,
    })
    const updated = await writeSkill(db, context(), {
      ...skill(agentId, 'deploy', 'Run deploy --env production.'),
      revision: 1,
    })

    expect(repeat.replayed).toBe(true)
    expect(stale.status).toBe('conflict')
    expect(updated.status).toBe('applied')
    const row = await readSkill(db, agentId, 'deploy')
    expect(row).toMatchObject({ body: 'Run deploy --env production.', revision: 2 })
  })

  it('purges stale skill write and status audits, including a missing skill', async () => {
    const agentId = uuidv7()
    const name = 'deploy'
    const key = `${agentId}/${name}`
    const missing = context()
    const stale = context()
    expect(
      await writeSkill(db, missing, { ...skill(agentId, name, 'Run it.'), revision: 1 }),
    ).toMatchObject({ status: 'conflict', reason: 'no_skill' })
    await create(agentId, name, 'Run it.')
    expect(
      await setSkillStatus(db, stale, { agentId, name, revision: 99, status: 'archived' }),
    ).toMatchObject({ status: 'conflict', reason: 'target_changed' })
    for (const { opId } of [missing, stale]) {
      expect(await listMemoryLedgerByOp(db, { opId })).toMatchObject([
        { action: 'conflict', target: 'skill', targetId: key },
      ])
    }
    while ((await purgeAgentMemoryBatch(db, agentId, 1)) > 0) {
      /* drain bounded batches */
    }
    for (const { opId } of [missing, stale])
      expect(await listMemoryLedgerByOp(db, { opId })).toEqual([])
  })

  it.each(['write', 'archive'])(
    'audits a rolled-back %s revision claim as a job conflict',
    async (operation) => {
      const agentId = uuidv7()
      const name = 'deploy'
      await create(agentId, name, 'Original')
      const loser = {
        ...context(),
        beforeBatch: vi.fn<() => Promise<void>>().mockImplementationOnce(async () => {
          await writeSkill(db, context(), { ...skill(agentId, name, 'Winner'), revision: 1 })
        }),
      }
      const result =
        operation === 'write'
          ? await writeSkill(db, loser, { ...skill(agentId, name, 'Loser'), revision: 1 })
          : await setSkillStatus(db, loser, { agentId, name, revision: 1, status: 'archived' })
      expect(result).toEqual({
        status: 'conflict',
        reason: 'changed_during_write',
        replayed: false,
      })
      expect(await readSkill(db, agentId, name)).toMatchObject({
        body: 'Winner',
        revision: 2,
        status: 'active',
      })
      expect(await appliedResult(db, loser.opId)).toBeUndefined()
      expect(await jobOutcome(db, loser.jobId)).toBe('conflict')
      expect(await listMemoryLedgerByOp(db, { opId: loser.opId })).toMatchObject([
        {
          action: 'conflict',
          target: 'skill',
          targetId: `${agentId}/${name}`,
          detailJson: '{"reason":"changed_during_write"}',
        },
      ])
    },
  )
})

describe('skills in a working agent', () => {
  it('selects at most 50 recent active skills and sorts them deterministically by name', async () => {
    const agentId = uuidv7()
    for (let index = 0; index <= 50; index++) {
      const written = await writeSkill(
        db,
        context(1_000 + index),
        skill(agentId, `step-${index}`, 'Do it.'),
      )
      expect(written.status).toBe('applied')
      if (index === 0) await useSkill(db, agentId, 'step-0', 1_000)
    }

    const listed = (await visibleSkills(db, agentId)).map((row) => row.name)

    expect(SKILL_LIST_LIMIT).toBe(50)
    expect(listed).toHaveLength(50)
    expect(listed).not.toContain('step-0')
    expect(listed).toContain('step-50')
    expect(listed).toEqual([...listed].sort((a, b) => a.localeCompare(b)))

    await runInDurableObject(env.AGENTS.getByName(agentId), async (_, state) => {
      let now = 3_000
      const local = await openLocalDb(state.storage)
      const memory = {
        env,
        agentId: () => agentId,
        local: async () => local,
        sharedSpaces: async () => [],
        now: () => now,
      }
      await refreshAlwaysLoaded(memory)
      expect((await storedSkills(memory)).map((row) => row.name)).toEqual(listed)
      const revisions = () => memoryRevisions(db, [`agent:${agentId}`])
      const old = await revisions()
      // Equal recency: step-0 sorts before step-1 and takes the last visible slot.
      expect(await useSkill(db, agentId, 'step-0', 1_001)).toBe('Do it.')
      const promoted = await revisions()
      expect(promoted).not.toEqual(old)
      expect((await visibleSkills(db, agentId)).map((row) => row.name)).toContain('step-0')
      now += REVISION_CHECK_INTERVAL_MS
      await refreshAlwaysLoadedIfChanged(memory)
      const names = (await storedSkills(memory)).map((row) => row.name)
      expect(names).toContain('step-0')
      expect(names).not.toContain('step-1')
      expect(await readSkill(db, agentId, 'step-0')).toMatchObject({ revision: 1, useCount: 2 })
      // The newer use commits while the older call is waiting to submit its batch.
      const batch = db.batch.bind(db)
      vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
        expect(await useSkill(db, agentId, 'step-0', 1_002)).toBe('Do it.')
        return batch(statements)
      })
      expect(await useSkill(db, agentId, 'step-0', 1_000)).toBe('Do it.')
      expect(await readSkill(db, agentId, 'step-0')).toMatchObject({
        lastUsedAt: 1_002,
        useCount: 4,
      })
      expect((await visibleSkills(db, agentId)).map((row) => row.name)).toEqual(names)
      expect(await revisions()).toEqual(promoted)
    })

    // A use can be older than a subsequent body update. The later write must win the cutoff.
    const updated = await writeSkill(db, context(2_000), {
      ...skill(agentId, 'step-0', 'Updated procedure.'),
      revision: 1,
    })
    expect(updated.status).toBe('applied')
    const after = (await visibleSkills(db, agentId)).map((row) => row.name)
    expect(after).toContain('step-0')
    expect(after).not.toContain('step-1')
  })

  it('lists only its active skills and reads one with skill_read, counting the use', async () => {
    const agentId = await newAgentId()
    await create(agentId, 'deploy', 'Run wrangler deploy --env production.')
    await create(agentId, 'old', 'Archived.')
    await create(uuidv7(), 'secret', 'Not yours.')
    await setSkillStatus(db, context(), { agentId, name: 'old', revision: 1, status: 'archived' })
    expect((await visibleSkills(db, agentId)).map((row) => row.name)).toEqual(['deploy'])

    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('Nothing.')
      bodies.push(body)
      return toolResults(body) === 0
        ? toolCallResponse({ name: 'skill_read', arguments: { name: 'deploy' } })
        : textResponse('Deployed.')
    })

    await exports.default.sendMessage(agentId, { requestId: 'deploy', content: 'Deploy it' })
    await expect
      .poll(
        async () => {
          using result = await exports.default.submission(agentId, 'deploy')
          return result?.submission.status
        },
        { timeout: 10_000 },
      )
      .toBe('done')

    expect(bodies[0]).toContain('- deploy: How to deploy')
    expect(bodies[0]).not.toContain('- secret:')
    expect(bodies.at(-1)).toContain('Run wrangler deploy --env production.')
    expect((await readSkill(db, agentId, 'deploy'))?.useCount).toBe(1)
  })
})

describe('skill curation', () => {
  it('keeps a restored skill at the next curation and restarts its retention period', async () => {
    const agentId = await newAgentId()
    const now = Date.now()
    await writeSkill(
      db,
      { ...context(), now: now - 40 * DAY },
      skill(agentId, 'restored', 'Keep me.'),
    )
    await curateSkills(db, 'archive-old', now)
    const archived = await readSkill(db, agentId, 'restored')
    expect(archived?.status).toBe('archived')
    const restore = { ...context(), now }
    const target = {
      agentId,
      name: 'restored',
      revision: archived?.revision ?? 0,
      status: 'active',
    } as const
    expect((await setSkillStatus(db, restore, target)).status).toBe('applied')
    expect((await setSkillStatus(db, { ...restore, now: now + DAY }, target)).replayed).toBe(true)
    await curateSkills(db, 'next-day', now + DAY)
    expect(await readSkill(db, agentId, 'restored')).toMatchObject({
      status: 'active',
      updatedAt: now,
    })
    await curateSkills(db, 'unused-again', now + 31 * DAY)
    expect((await readSkill(db, agentId, 'restored'))?.status).toBe('archived')
  })

  it('audits an archive that loses the selected revision to a body update', async () => {
    const agentId = uuidv7()
    const now = -40 * DAY
    await writeSkill(db, context(now - 31 * DAY), skill(agentId, 'deploy', 'Original'))
    const batch = db.batch.bind(db)
    vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
      expect(
        await writeSkill(db, context(), { ...skill(agentId, 'deploy', 'Winner'), revision: 1 }),
      ).toMatchObject({ status: 'applied' })
      return batch(statements)
    })
    const runId = uuidv7()
    expect(await curateSkills(db, runId, now)).toBe(0)
    expect(await readSkill(db, agentId, 'deploy')).toMatchObject({
      body: 'Winner',
      revision: 2,
      status: 'active',
    })
    const opId = `curate:${agentId}/deploy@1`
    expect(await appliedResult(db, opId)).toBeUndefined()
    expect(await listMemoryLedgerByOp(db, { opId })).toMatchObject([
      {
        action: 'conflict',
        target: 'skill',
        targetId: `${agentId}/deploy`,
        detailJson: '{"reason":"changed_during_write"}',
      },
    ])
    expect(await jobOutcome(db, runId)).toBe('conflict')
  })

  it('does not commit a stale archive when a skill read finishes just before its batch', async () => {
    const agentId = uuidv7()
    const scope = `agent:${agentId}` as const
    const now = -40 * DAY
    const updatedAt = now - 31 * DAY
    await writeSkill(db, context(updatedAt), skill(agentId, 'deploy', 'Still useful.'))
    const before = await memoryRevisions(db, [scope])
    const batch = db.batch.bind(db)
    vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
      expect(await useSkill(db, agentId, 'deploy', now)).toBe('Still useful.')
      return batch(statements)
    })

    expect(await curateSkills(db, 'intervening-use', now)).toBe(0)
    expect(await readSkill(db, agentId, 'deploy')).toMatchObject({
      status: 'active',
      revision: 1,
      updatedAt,
      lastUsedAt: now,
      useCount: 1,
    })
    const opId = `curate:${agentId}/deploy@1`
    expect(await appliedResult(db, opId)).toBeUndefined()
    expect(await listMemoryLedgerByOp(db, { opId })).toEqual([])
    expect(await memoryRevisions(db, [scope])).toEqual(before)

    expect(await curateSkills(db, 'unused-later', now + 31 * DAY)).toBe(1)
    expect(await readSkill(db, agentId, 'deploy')).toMatchObject({
      status: 'archived',
      revision: 2,
    })
    expect(await listMemoryLedgerByOp(db, { opId })).toHaveLength(1)
  })

  it('returns no body and counts no use when curation commits before the use update', async () => {
    const agentId = uuidv7()
    const now = -40 * DAY
    await writeSkill(db, context(now - 31 * DAY), skill(agentId, 'deploy', 'Archived.'))
    const increment = skillsRepository.incrementSkillUse
    vi.spyOn(skillsRepository, 'incrementSkillUse').mockImplementationOnce(async (...args) => {
      expect(await curateSkills(db, 'archive-before-use', now)).toBe(1)
      return increment(...args)
    })

    expect(await useSkill(db, agentId, 'deploy', now)).toBeUndefined()
    expect(await readSkill(db, agentId, 'deploy')).toMatchObject({
      status: 'archived',
      revision: 2,
      useCount: 0,
      lastUsedAt: null,
    })
  })

  it('archives a skill unused for 30 days and keeps one used since', async () => {
    const agentId = await newAgentId()
    await create(agentId, 'idle', 'Unused.')
    await create(agentId, 'busy', 'Used.')
    const now = Date.now()
    await updateSkillLastUsedAt(db, { agentId, name: 'busy', lastUsedAt: now + 20 * DAY })

    await curateSkills(db, 'curate', now + 31 * DAY)

    expect((await readSkill(db, agentId, 'idle'))?.status).toBe('archived')
    expect((await readSkill(db, agentId, 'busy'))?.status).toBe('active')
  })

  it('writes a skill from a consolidate job of the memory agent', async () => {
    const agentId = await newAgentId()
    const scope = `agent:${agentId}` as const
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      const step = toolResults(body)
      if (!body.includes(`Job: consolidate scope ${scope}`)) return textResponse('Nothing.')
      if (step === 0) return toolCallResponse({ name: 'list_skills', arguments: {} })
      if (step === 1) {
        return toolCallResponse({
          name: 'skill_write',
          arguments: {
            name: 'bisect',
            description: 'Find the commit that caused a regression',
            body: 'Run git bisect.',
            evidence: 'entries 4-9 and 30-41',
          },
        })
      }
      return textResponse('Wrote a skill.')
    })

    const memoryAgent = env.AGENTS.getByName(MEMORY_AGENT_NAME)
    const status = await memoryAgent.enqueue({ kind: 'consolidate', scope, day: '2026-10-21' })

    await expect
      .poll(async () => (await memoryAgent.jobStatus(status.jobId))?.outcome, { timeout: 10_000 })
      .toBe('persisted')
    expect((await readSkill(db, agentId, 'bisect'))?.body).toBe('Run git bisect.')
  })
})
