import { uuidv7 } from '../../../../shared/uuid.ts'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { newAgentId, seedOnce, updateSettings } from '../../../../testing/management.ts'
import { mockModel, say } from '../../../../testing/conversation.ts'
import {
  db,
  memoryAgent,
  activeContents,
  runScriptedJob,
  write,
} from '../../../../testing/memory.ts'
import { waitForAnswer } from '../../../../testing/rpc.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolResults,
} from '../../../../testing/model.ts'
import { extractionCheckpoint } from '../../../memory/store/checkpoint.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

describe('extraction read bounds', () => {
  it('cannot checkpoint entries that did not fit in the model-visible page', async () => {
    const agentId = await newAgentId()
    mockModel({ usage: () => 5 })
    const body = '語'.repeat(15_990)
    for (const name of ['first', 'second', 'third']) await say(agentId, name, body + name)
    const source = await env.AGENTS.getByName(agentId).readEntries({ after: 0, limit: 100 })
    const { outputs } = await runScriptedJob(
      { kind: 'extract', sourceAgentId: agentId, afterEntry: 0 },
      [
        { name: 'read_entries', arguments: {} },
        { name: 'finish_extraction', arguments: { lastEntryId: source.through } },
      ],
    )
    expect(await extractionCheckpoint(db, agentId)).toBe(0)
    expect(outputs[0]).toContain(body + 'first')
    expect(outputs[0]).not.toContain('third')
    expect(outputs[0]).toMatch(/\(more after #\d+\)$/u)
    expect(outputs[0]).not.toContain('Output truncated')
    expect(outputs[1]).toContain('read range')
  })

  it.each([true, false])(
    'filters readable required rules before limiting comparisons (subscribed=%s)',
    async (subscribed) => {
      const agentId = await newAgentId()
      const space = uuidv7()
      await updateSettings(agentId, { sharedSpaces: subscribed ? [space] : [] })
      mockModel({ usage: () => 5 })
      await say(agentId, 'source', 'Review the build rules.')
      const required = await write({
        scope: `shared:${space}`,
        sourceAgentId: 'memory',
        kind: 'instruction',
        required: true,
        content: 'Use the shared build rule.',
      })
      const local = {
        scope: `agent:${agentId}` as const,
        sourceAgentId: agentId,
        kind: 'instruction' as const,
      }
      await write({
        ...local,
        content: 'Local exception',
        overrides: required,
        sourceEntries: { from: 2, to: 2 },
      })
      for (let n = 0; n < 10; n++) {
        await write({ ...local, content: `Build rule ${n}`, sourceEntries: { from: 1, to: 1 } })
      }
      const { outputs } = await runScriptedJob(
        { kind: 'extract', sourceAgentId: agentId, afterEntry: 0 },
        [{ name: 'read_entries', arguments: {} }],
      )
      expect(outputs[0]?.match(/- id=/g)).toHaveLength(10)
      expect(outputs[0]?.includes('Local exception')).toBe(!subscribed)
      expect(outputs[0]?.includes('More active memories cite this page')).toBe(!subscribed)
    },
  )

  it.each(['checkpoint', 'citation', 'skip', 'valid'] as const)(
    'checks %s against the read page',
    async (mode) => {
      const agentId = await newAgentId()
      if (mode === 'valid') {
        for (const [owner, from, content] of [
          [agentId, 1, 'Already remembered'],
          [agentId, 999999, 'Future evidence'],
          [uuidv7(), 1, 'Peer evidence'],
        ] as const) {
          await write({
            scope: `agent:${owner}`,
            sourceAgentId: owner,
            kind: 'event',
            content,
            sourceEntries: { from, to: from },
          })
        }
      }
      const responses: string[] = []
      let through = 0
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        const body = requestBody(init)
        if (!isMemoryAgentRequest(body)) return textResponse('Noted.')
        const step = toolResults(body)
        if (step === 0)
          return toolCallResponse({
            name: 'read_entries',
            arguments: mode === 'skip' ? { after: 999999 } : {},
          })
        responses.push(body)
        through = Number(/through #(\d+)/.exec(body)?.[1] ?? 0)
        if (step === 1 && mode !== 'skip')
          return toolCallResponse(
            mode === 'citation'
              ? {
                  name: 'memory_write',
                  arguments: {
                    kind: 'fact',
                    content: 'Invented evidence',
                    sourceEntryFrom: through + 100,
                  },
                }
              : {
                  name: 'finish_extraction',
                  arguments: { lastEntryId: through + (mode === 'valid' ? 0 : 100) },
                },
          )
        return textResponse('Finished.')
      })
      await exports.default.sendMessage(agentId, {
        requestId: 'source',
        content: 'Actual evidence',
      })
      await waitForAnswer(agentId, 'source')
      const queued = await memoryAgent().enqueue({
        kind: 'extract',
        sourceAgentId: agentId,
        afterEntry: 0,
      })
      await expect
        .poll(async () => (await memoryAgent().jobStatus(queued.jobId))?.status, {
          timeout: 10_000,
        })
        .toBe('settled')
      if (mode === 'valid') {
        expect(responses[0]).toContain('Already remembered')
        expect(responses[0]).not.toContain('Future evidence')
        expect(responses[0]).not.toContain('Peer evidence')
        expect(through).toBeGreaterThan(0)
        expect(await extractionCheckpoint(db, agentId)).toBe(through)
      } else {
        expect(await extractionCheckpoint(db, agentId)).toBe(0)
        expect(await activeContents(agentId)).toEqual([])
        expect(responses.join('\n')).toContain('read range')
      }
    },
  )
})

describe('job kinds', () => {
  it('refuses the extraction tools in a job of another kind', async () => {
    const { outputs } = await runScriptedJob(
      {
        kind: 'remember',
        sourceAgentId: uuidv7(),
        content: 'Read my history',
        sourceEntries: { from: 1, to: 1 },
      },
      [
        { name: 'read_entries', arguments: {} },
        { name: 'finish_extraction', arguments: { lastEntryId: 1 } },
      ],
    )

    expect(outputs[0]).toContain('read_entries needs an extract job')
    expect(outputs[1]).toContain('finish_extraction needs an extract job')
  })
})
