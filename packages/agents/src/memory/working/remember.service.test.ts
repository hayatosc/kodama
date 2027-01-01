import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { claimRememberTurn } from '../../agent/local-db/memory.repository.ts'
import { mockModel } from '../../testing/conversation.ts'
import { newAgentId, seedOnce } from '../../testing/management.ts'
import { listAllMemoryJobs } from '../../testing/test-db.repository.ts'
import { jobId, MEMORY_AGENT_NAME } from '../jobs.ts'
import { REMEMBER_LIMIT_PER_TURN, requestRemember } from './remember.service.ts'

beforeAll(seedOnce)
afterEach(() => vi.restoreAllMocks())

it('leaves every slot available after rejecting invalid normalized content', async () => {
  const agentId = await newAgentId()
  await runInDurableObject(env.AGENTS.getByName(agentId), async (_, state) => {
    const local = await openLocalDb(state.storage)
    for (const [index, content] of [' ', '\t\n', 'x'.repeat(2_001)].entries()) {
      await expect(
        requestRemember(
          { env, agentId: () => agentId, local: async () => local, sharedSpaces: async () => [] },
          `invalid-${index}`,
          content,
          async () => 17,
        ),
      ).rejects.toThrow()
    }
    for (const task of ['first', 'second', 'third']) {
      expect(claimRememberTurn(local, task, 17, REMEMBER_LIMIT_PER_TURN)).toBe(17)
    }
  })
})

it('rolls back the memory slot when approval consumption fails', async () => {
  mockModel({ usage: () => 5 })
  const agentId = await newAgentId()
  await runInDurableObject(env.AGENTS.getByName(agentId), async (_, state) => {
    const local = await openLocalDb(state.storage)
    const save = (consume: () => void) =>
      requestRemember(
        { env, agentId: () => agentId, local: async () => local, sharedSpaces: async () => [] },
        'expired',
        'Run the release checks',
        async () => 17,
        consume,
      )
    await expect(
      save(() => {
        throw new Error('approval_unavailable')
      }),
    ).rejects.toThrow('approval_unavailable')
    const consume = vi.fn()
    const job = await save(consume)
    expect((await save(consume)).jobId).toBe(job.jobId)
    expect(consume).toHaveBeenCalledTimes(1)
    for (let index = 1; index < REMEMBER_LIMIT_PER_TURN; index++) {
      expect(claimRememberTurn(local, String(index), 17, REMEMBER_LIMIT_PER_TURN)).toBe(17)
    }
    expect(claimRememberTurn(local, 'overflow', 17, REMEMBER_LIMIT_PER_TURN)).toBeUndefined()
  })
})

it('recovers the third slot after interrupted enqueue and lost acknowledgement across evictions', async () => {
  mockModel({ usage: () => 5 })
  const sourceAgentId = await newAgentId()
  const source = env.AGENTS.getByName(sourceAgentId)
  const memory = env.AGENTS.getByName(MEMORY_AGENT_NAME)
  const content = 'Run the release checks'
  const original = 17
  const expectedId = await jobId({
    kind: 'remember',
    sourceAgentId,
    content,
    sourceEntries: { from: original, to: original },
  })
  await runInDurableObject(source, async (_, state) => {
    const local = await openLocalDb(state.storage)
    for (const task of ['first', 'second']) {
      expect(claimRememberTurn(local, task, original, REMEMBER_LIMIT_PER_TURN)).toBe(original)
    }
  })

  const run = (task: string, anchor: number, error?: string) =>
    runInDurableObject(source, async (_, state) => {
      const result = requestRemember(
        {
          env:
            error === 'interrupted'
              ? {
                  MEMORY_DB: env.MEMORY_DB,
                  ARCHIVE: env.ARCHIVE,
                  get AGENTS(): typeof env.AGENTS {
                    throw new Error('interrupted')
                  },
                }
              : env,
          agentId: () => sourceAgentId,
          local: () => openLocalDb(state.storage),
          sharedSpaces: async () => [],
        },
        task,
        content,
        async () => anchor,
      )
      if (error) await expect(result).rejects.toThrow(error)
      else expect((await result).jobId).toBe(expectedId)
    })

  await run('third', original, 'interrupted')
  expect(await memory.jobStatus(expectedId)).toBeUndefined()
  await evictDurableObject(source)
  await run('third', 23)
  expect(await memory.jobStatus(expectedId)).toBeDefined()
  await evictDurableObject(source)
  await run('third', 24)
  await run('fourth', original, 'at most 3 memories per turn')
  await expect.poll(async () => (await memory.jobStatus(expectedId))?.outcome).toBe('declined')
  await runInDurableObject(memory, async (_, state) => {
    const jobs = listAllMemoryJobs((await openLocalDb(state.storage)).sql)
    expect(jobs.filter((row) => row.payloadJson.includes(sourceAgentId))).toMatchObject([
      { jobId: expectedId, attempts: 1 },
    ])
  })
})
