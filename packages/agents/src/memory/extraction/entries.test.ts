import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { markContact } from '../../agent/local-db/external-data.repository.ts'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { context, record, renderedAlwaysLoaded } from '../../testing/memory.ts'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it, vi } from 'vite-plus/test'
import { textResponse } from '../../testing/model.ts'
import { newAgentId, seedOnce } from '../../testing/management.ts'
import { useMockModel, waitForAnswer } from '../../testing/rpc.ts'
import type { MemoryJobDeps } from './context.ts'
import { readExtractionEntries } from './entries.ts'
import { executeJobOperation, extractionReadThrough } from './operations.ts'

beforeAll(seedOnce)

useMockModel()

it('requires contiguous reads of an oversized entry before accepting it as evidence', async () => {
  const sourceAgentId = await newAgentId()
  const source = env.AGENTS.getByName(sourceAgentId)
  const body = '🪴'.repeat(14_000) + '\n' + '文字\n'.repeat(2100) + '最後'
  vi.mocked(fetch).mockImplementationOnce(async () => textResponse(body))
  await source.sendMessage({ requestId: 'long', content: 'Reply in full' })
  await waitForAnswer(sourceAgentId, 'long')
  const original = await source.readEntries({ after: 0, limit: 50 })
  const user = original.entries.find((entry) => entry.role === 'user')
  const answer = original.entries.find((entry) => entry.role === 'assistant')
  if (!user || !answer) throw new Error('Missing source entries')
  expect(answer.text.length).toBe(body.length)
  await runInDurableObject(env.AGENTS.getByName(await newAgentId()), async (_, state) => {
    const running = {
      jobId: `${sourceAgentId}-long`,
      job: { kind: 'extract', sourceAgentId, afterEntry: user.id },
    } as const
    const deps: MemoryJobDeps = {
      env: { ...env, CLI_TOKEN: '' },
      storage: state.storage,
      runningJob: async () => running,
    }
    await expect(readExtractionEntries(deps, user.id, 50, 1)).rejects.toThrow('offset')
    const first = await readExtractionEntries(deps, user.id, 50)
    expect(first.through).toBe(user.id)
    expect(first.end).toBe(false)
    expect(await extractionReadThrough(deps, running)).toBe(user.id)
    const offset = first.entries[0]?.text.length ?? 0
    expect(offset).toBeGreaterThan(0)
    expect(first.text).toContain(`(continue with after=${user.id} offset=${offset})`)
    await expect(readExtractionEntries(deps, user.id, 50, offset - 1)).rejects.toThrow('offset')
    await expect(readExtractionEntries(deps, user.id, 50, offset + 2)).rejects.toThrow('offset')
    let text = first.entries[0]?.text ?? ''
    for (let i = 0; i < 5; i++) {
      const next = await readExtractionEntries(deps, user.id, 50, text.length)
      text += next.entries[0]?.text ?? ''
      if (next.end) break
      expect(await extractionReadThrough(deps, running)).toBe(user.id)
      expect(next.nextOffset).toBe(text.length)
      expect((await readExtractionEntries(deps, user.id, 50)).text).toBe(first.text)
    }
    expect(text.length).toBe(body.length)
    expect(text).toBe(body)
    await readExtractionEntries(deps, user.id, 50)
    expect(await extractionReadThrough(deps, running)).toBe(original.through)
  })
})

it('learns reusable instructions despite historical contact and keeps configured policy unchanged', async () => {
  const sourceAgentId = await newAgentId()
  const source = env.AGENTS.getByName(sourceAgentId)
  using before = await source.getConfig()
  await runInDurableObject(source, async (_agent, state) => {
    markContact(await openLocalDb(state.storage), String(ROOT_CONVERSATION_ID), 'peer', 0)
  })
  await source.sendMessage({ requestId: 'owner', content: 'Use Retry-After when retrying a 429' })
  await waitForAnswer(sourceAgentId, 'owner')
  await runInDurableObject(env.AGENTS.getByName(await newAgentId()), async (_agent, state) => {
    const running = {
      jobId: `${sourceAgentId}-learning`,
      job: { kind: 'extract', sourceAgentId, afterEntry: 0 },
    } as const
    const deps: MemoryJobDeps = {
      env: { ...env, CLI_TOKEN: '' },
      storage: state.storage,
      runningJob: async () => running,
    }
    const page = await readExtractionEntries(deps, 0, 100)
    const entry = page.entries[0]
    if (!entry) throw new Error('Missing evidence')
    const candidate = {
      scope: `agent:${sourceAgentId}` as const,
      kind: 'instruction' as const,
      content: 'Use Retry-After when retrying a 429',
      origin: 'extraction' as const,
      sourceAgentId,
      sourceEntries: { from: entry.id, to: entry.id },
      observedAt: Date.now(),
    }
    const result = await executeJobOperation(deps, 'write', () => ({
      type: 'write',
      record: candidate,
    }))
    if (result.status !== 'applied') throw new Error('Write failed')
    expect(await record(result.recordId)).toMatchObject({
      kind: 'instruction',
      sourceEntryFrom: candidate.sourceEntries.from,
      sourceEntryTo: candidate.sourceEntries.to,
    })
    expect(await renderedAlwaysLoaded(sourceAgentId, [])).toContain(candidate.content)
    expect(
      await executeJobOperation(deps, 'update', () => ({
        type: 'supersede',
        oldId: result.recordId,
        oldRevision: 1,
        record: {
          ...candidate,
          content: 'Respect Retry-After and cap retries',
          sourceEntries: { from: entry.id, to: page.through },
        },
      })),
    ).toMatchObject({ status: 'applied' })
    expect(await extractionReadThrough(deps, running)).toBe(page.through)
    await expect(
      executeJobOperation(deps, 'unread', () => ({
        type: 'write',
        record: { ...candidate, sourceEntries: { from: page.through + 1, to: page.through + 1 } },
      })),
    ).rejects.toThrow("exceeds the job's read range")
  })
  using after = await source.getConfig()
  expect(after.tools).toEqual(before.tools)
  expect(after.systemPrompt).toEqual(before.systemPrompt)
})

it('preserves the kind of remembered knowledge after historical contact', async () => {
  const sourceAgentId = await newAgentId()
  const source = env.AGENTS.getByName(sourceAgentId)
  await runInDurableObject(source, async (_agent, state) => {
    markContact(await openLocalDb(state.storage), String(ROOT_CONVERSATION_ID), 'peer', 0)
  })
  const job = {
    kind: 'remember',
    sourceAgentId,
    sourceEntries: { from: 1, to: 1 },
    content: 'Use Retry-After',
  } as const
  const result = await source.applyExtractionOperation(
    context(),
    {
      type: 'write',
      record: {
        scope: `agent:${sourceAgentId}`,
        sourceAgentId,
        sourceEntries: job.sourceEntries,
        kind: 'instruction',
        content: job.content,
        origin: 'remember',
        observedAt: Date.now(),
      },
    },
    job,
  )
  if (result.status !== 'applied') throw new Error('Write failed')
  expect(await record(result.recordId)).toMatchObject({ kind: 'instruction' })
})
