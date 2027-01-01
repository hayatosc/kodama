import { uuidv7 } from '../../../shared/uuid.ts'
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { setAlarm } from '../../agent/runtime/alarms.ts'
import { openLocalDb } from '../../agent/storage/db.ts'
import { updateMemoryJobStartedAt } from '../../../testing/test-db.ts'
import { JOB_TIME_LIMIT_MS } from './runner.ts'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { AgentObject } from '../../../entrypoints/durable-object.ts'
import { memoryAgent } from '../../../testing/memory.ts'
import { rejectionInObject } from '../../../testing/rpc.ts'
import { MEMORY_AGENT_NAME } from '../jobs.ts'
import { newAgentId, seedOnce } from '../../../testing/management.ts'
import { workspaceObjectName } from '../../../shared/workspace-object-name.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

describe('the memory agent', () => {
  it('preserves dedicated hooks when development RPC dispatches from the exported prototype', async () => {
    await runInDurableObject(memoryAgent(), async (instance) => {
      const rpc = AgentObject.prototype
      await expect(rpc.enqueue.call(instance, { kind: 'unknown' })).rejects.toThrow('Invalid type')
      expect(await rpc.jobStatus.call(instance, 'unknown-job')).toBeUndefined()
      const message = { requestId: 'dev-direct', content: 'Do not admit this input' }
      await expect(rpc.sendMessage.call(instance, message)).rejects.toThrow('use enqueue')
      await expect(rpc.send.call(instance, message)).rejects.toThrow('use enqueue')
      await expect(rpc.sendTo.call(instance, uuidv7(), message)).rejects.toThrow(
        'does not message other agents',
      )
      await expect(rpc.readEntries.call(instance, { after: 0, limit: 5 })).rejects.toThrow(
        'no entries to extract',
      )
      await expect(rpc.memoryChanged.call(instance)).rejects.toThrow('no memory of its own')
    })
  })

  it('cancel stops the running job, which is queued again like a failed attempt', async () => {
    const started = Promise.withResolvers<void>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          started.resolve()
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          })
        }),
    )
    const { jobId } = await memoryAgent().enqueue({
      kind: 'remember',
      sourceAgentId: uuidv7(),
      content: 'A job that is cancelled',
      sourceEntries: { from: 1, to: 1 },
    })
    await started.promise
    expect(await memoryAgent().jobStatus(jobId)).toMatchObject({ status: 'running', attempts: 1 })

    await memoryAgent().cancel()

    await expect
      .poll(() => memoryAgent().jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'queued', attempts: 1 })
  })

  it('stops an attempt that runs past its time limit and retries the job', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          })
        }),
    )
    const { jobId } = await memoryAgent().enqueue({
      kind: 'remember',
      sourceAgentId: uuidv7(),
      content: 'A job whose provider never answers',
      sourceEntries: { from: 1, to: 1 },
    })
    await expect
      .poll(() => memoryAgent().jobStatus(jobId))
      .toMatchObject({ status: 'running', attempts: 1 })
    const heartbeat = async (startedAt?: number) => {
      await runInDurableObject(memoryAgent(), async (_instance, state) => {
        if (startedAt !== undefined) {
          const local = await openLocalDb(state.storage)
          updateMemoryJobStartedAt(local.sql, { jobId, startedAt })
        }
        await setAlarm(state.storage, 'jobs', Date.now())
      })
      await runDurableObjectAlarm(memoryAgent())
    }

    await heartbeat()
    expect(await memoryAgent().jobStatus(jobId)).toMatchObject({ status: 'running', attempts: 1 })

    await heartbeat(Date.now() - JOB_TIME_LIMIT_MS - 1)
    await expect
      .poll(() => memoryAgent().jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'queued', attempts: 1 })
  })

  it('takes input only through its job queue', async () => {
    expect(
      await rejectionInObject(memoryAgent(), (agent) =>
        agent.sendMessage({ requestId: 'direct', content: 'Remember this' }),
      ),
    ).toMatch(/enqueue/)
    expect(
      await rejectionInObject(memoryAgent(), (agent) => agent.enqueue({ kind: 'unknown' })),
    ).toMatch(/Invalid type/)
  })

  it('rejects the calls that only make sense on a working agent', async () => {
    expect(
      await rejectionInObject(memoryAgent(), (agent) =>
        agent.sendTo(uuidv7(), { requestId: 'contact', content: 'Hello' }),
      ),
    ).toContain('does not message other agents')
    expect(
      await rejectionInObject(memoryAgent(), (agent) => agent.readEntries({ after: 0, limit: 5 })),
    ).toMatch(/no entries/)
    expect(await rejectionInObject(memoryAgent(), (agent) => agent.memoryChanged())).toMatch(
      /no memory of its own/,
    )
  })

  it('uses the default model when MEMORY_MODEL_* are not set', async () => {
    using config = await memoryAgent().getConfig()
    expect(config.model).toEqual({
      provider: env.DEFAULT_MODEL_PROVIDER,
      modelId: env.DEFAULT_MODEL_ID,
    })
  })

  it('routes each object role by behavior and rejects commands meant for another role', async () => {
    const rejection = (promise: Promise<unknown>) =>
      promise.then(
        () => '',
        (error: unknown) => String(error),
      )
    expect(await rejection(Promise.resolve(exports.default.snapshot(MEMORY_AGENT_NAME)))).toMatch(
      /agentId/,
    )
    const working = env.AGENTS.getByName(uuidv7())
    expect(await rejectionInObject(working, async (agent) => agent.workspaceState())).toMatch(
      /object_role_mismatch/,
    )
    expect(
      await runInDurableObject(working, async (agent) => (await agent.getConfig()).model),
    ).toBeDefined()
    expect(
      await rejectionInObject(working, (agent) =>
        agent.enqueue({ kind: 'extract', sourceAgentId: 'a', afterEntry: 0 }),
      ),
    ).toMatch(/Only the memory agent/)

    expect(await rejectionInObject(memoryAgent(), async (agent) => agent.workspaceState())).toMatch(
      /object_role_mismatch/,
    )
    expect(
      await runInDurableObject(memoryAgent(), (agent) => agent.jobStatus('unknown-job')),
    ).toBeUndefined()

    const agentId = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'role-room',
      name: 'Role room',
      memberIds: [agentId],
    })
    const room = env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId))
    expect(
      await rejectionInObject(room, async (agent) =>
        agent.sendMessage({ requestId: 'direct', content: 'Wrong role' }),
      ),
    ).toMatch(/object_role_mismatch/)
    expect(
      await rejectionInObject(room, async (agent) => agent.enqueue({ kind: 'unknown' })),
    ).toMatch(/object_role_mismatch/)
    expect(await runInDurableObject(room, (agent) => agent.workspaceState())).toMatchObject({
      workspaceId: workspace.workspaceId,
    })
  })
})
