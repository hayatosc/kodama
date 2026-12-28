import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, expect, it, vi } from 'vite-plus/test'
import { activeContents, memoryAgent } from '../../../testing/memory.ts'
import {
  createMemoryAgentTools,
  jobPrompt,
  memoryAgentSettings,
  memoryHarnessOptions,
} from './config.ts'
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

afterEach(() => vi.restoreAllMocks())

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
        job: {
          kind: 'remember',
          sourceAgentId: agentId,
          content: args.content,
          sourceEntries: { from: 1, to: 1 },
        },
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

it('leaves the worth of a memory to the owner who asked for it', () => {
  const job = {
    kind: 'remember' as const,
    sourceAgentId: 'research-1',
    content: 'The fee is 500 yen.',
    sourceEntries: { from: 1, to: 1 },
  }
  expect(jobPrompt(job)).toContain('has no lasting value')
  for (const source of [{ sourceWorkspaceId: 'workspace-1' }, { ownerAsked: true }]) {
    const asked = jobPrompt({ ...job, ...source })
    expect(asked).toContain('The owner asked')
    expect(asked).not.toContain('has no lasting value')
  }
})

it('prompts workspace extraction to prefer explicit mentions over quoted reply authors', () => {
  const prompt = jobPrompt(
    {
      kind: 'extract',
      sourceKind: 'workspace',
      sourceWorkspaceId: 'workspace-1',
      afterEntry: 0,
    },
    {
      workspaceId: 'workspace-1',
      status: 'active',
      extracts: true,
      name: '比較ルーム',
      instructions: '根拠を残す',
      sharedSpaces: ['global'],
      members: [
        {
          agentId: 'research-1',
          displayName: 'research',
          status: 'active',
          participation: 'normal',
        },
        {
          agentId: 'reviewer-1',
          displayName: 'reviewer',
          status: 'active',
          participation: 'normal',
        },
      ],
    },
  )
  expect(prompt).toContain('agent:research-1')
  expect(prompt).toContain('agent:reviewer-1')
  expect(prompt).toContain('only those mentioned members are the audience')
  expect(prompt).toContain('quoted reply author is context only')
  expect(prompt).toContain('Never write shared scopes from workspace extraction')
})
