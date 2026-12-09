/** The memory agent has a dedicated registry, without working-agent contact capabilities. @module */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test'
import { activeContents, memoryAgent } from '../../../testing/memory.ts'
import { createMemoryAgentTools, memoryAgentSettings, memoryHarnessOptions } from './config.ts'
import { newAgentId, seedOnce } from '../../../testing/management.ts'

import { Harness } from '@earendil-works/pi-durable'
import { openDurableObjectSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/cloudflare'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import type { MemoryJobDeps } from '../../../memory/extraction/context.ts'
import { testCredentialStore } from '../../../testing/credentials.ts'
import { uuidv7 } from '../../../lib/uuid.ts'
import { requestBody, textResponse, toolCallResponse, toolResults } from '../../../testing/model.ts'
import { APPLIED_SETTINGS_KEY, PENDING_CONFIG_KEY } from '../../runtime/config-apply.ts'
import { waitForAllTasks } from '../../runtime/harness.ts'
import '@earendil-works/pi-ai/api/openai-responses'

afterEach(() => vi.restoreAllMocks())

// The memory agent needs the seeded installation and its credentials.
beforeAll(seedOnce)

it('never registers contact_agent in the memory agent tool set', async () => {
  const names = await runInDurableObject(memoryAgent(), (_instance, state) =>
    createMemoryAgentTools({
      env: { ...env, CLI_TOKEN: '' },
      storage: state.storage,
      runningJob: async () => undefined,
    }).map((tool) => tool.name),
  )
  expect(names.length).toBeGreaterThan(0)
  expect(names).not.toContain('contact_agent')
})

it.each(['deny', 'ask', 'auto', 'allow'] as const)(
  'rechecks a held %s policy when Pi recovers a committed memory_write execution',
  async (policy) => {
    const agentId = await newAgentId()
    const credentials = await testCredentialStore(agentId)
    const args = { kind: 'fact', content: 'Recovered record' }
    let last = ''
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
      last = requestBody(init)
      return toolResults(last) === 0
        ? toolCallResponse({ name: 'memory_write', arguments: args })
        : textResponse('Finished')
    })
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
      const settings = memoryAgentSettings(env)
      state.storage.kv.put(APPLIED_SETTINGS_KEY, settings)
      const entered = Promise.withResolvers<void>()
      const interrupted = Promise.withResolvers<undefined>()
      const open = async (runningJob: MemoryJobDeps['runningJob']) =>
        Harness.open(
          await openDurableObjectSqliteStorage(state.storage),
          memoryHarnessOptions(
            { ...env, CLI_TOKEN: '' },
            runningJob,
            state.storage,
            () => undefined,
            credentials,
          ),
          BACKGROUND_CONTEXT,
        )
      const first = await open(() => {
        entered.resolve()
        return interrupted.promise
      })
      try {
        const root = await first.root(BACKGROUND_CONTEXT)
        await root.submit({ type: 'input', content: 'Write the record' }, BACKGROUND_CONTEXT)
        await entered.promise
        expect((await first.inspect(BACKGROUND_CONTEXT)).tasks).toContainEqual(
          expect.objectContaining({
            record: expect.objectContaining({
              kind: 'pi.tool',
              state: expect.objectContaining({
                checkpoint: expect.objectContaining({ phase: 'execute', arguments: args }),
              }),
            }),
          }),
        )
      } finally {
        const closing = first.close(BACKGROUND_CONTEXT)
        interrupted.resolve(undefined)
        await closing
      }
      state.storage.kv.put(PENDING_CONFIG_KEY, {
        agentId,
        version: 2,
        settings: { ...settings, toolPolicy: { memory_write: policy } },
      })
      const second = await open(async () => ({
        jobId: uuidv7(),
        job: { kind: 'consolidate', scope: `agent:${agentId}`, day: '2026-12-06' },
      }))
      try {
        await waitForAllTasks(second)
      } finally {
        await second.close(BACKGROUND_CONTEXT)
      }
    })
    expect(await activeContents(agentId)).toEqual(policy === 'allow' ? [args.content] : [])
    if (policy !== 'allow') expect(last).toContain('denied by the agent')
  },
)
