import { env, exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { isMemoryAgentRequest, requestBody, textResponse } from '../../testing/model.ts'
import { getWork } from '../../control-plane/work.repository.ts'
import { updateAgentVersions } from '../../testing/test-db.repository.ts'
import { WorkspaceObject } from '../workspace/object.ts'
import type { WorkspaceWorkSource } from '../workspace/types.ts'
import { WorkObject } from './object.ts'

async function setup(name: string) {
  const agentId = await newAgentId()
  await updateAgentVersions(management, { agentId, currentVersion: 1, appliedVersion: 1 })
  const { workspaceId } = await exports.default.createWorkspace({
    requestId: uuidv7(),
    name,
    instructions: '',
    memberIds: [agentId],
  })
  const model = { calls: 0, open: false }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const body = requestBody(init)
    if (isMemoryAgentRequest(body)) return textResponse('')
    if (!body.includes('Context (selected by operator):')) return textResponse('了解しました')
    model.calls += 1
    const answer = `回答${model.calls}`
    while (!model.open) await new Promise((resolve) => setTimeout(resolve, 20))
    return textResponse(answer)
  })
  const sent = await exports.default.sendWorkspaceMessage(workspaceId, {
    requestId: uuidv7(),
    content: '調査をお願いします',
  })
  const request = {
    requestId: 'start',
    workspaceId,
    sourceMessageId: sent.message.messageId,
    assigneeAgentId: agentId,
    title: name,
    context: '確認',
  }
  return { agentId, workspaceId, model, request }
}

function awaitedRequest(agentId: string, workId: string) {
  return runInDurableObject(
    env.AGENTS.getByName(workObjectName(agentId, workId)),
    async (_instance, state) => state.storage.kv.get<string>('work:lastRequestId'),
  )
}

// Shadows the inherited method for one call, then uncovers the real one again.
function rejectNext(method: 'submitWorkInput' | 'submitWorkMessage') {
  Object.defineProperty(WorkObject.prototype, method, {
    configurable: true,
    value: async () => {
      Reflect.deleteProperty(WorkObject.prototype, method)
      throw new Error('submission_unavailable')
    },
  })
}

function interceptWorkSource(
  messageId: string,
  intercept: (
    read: number,
    source: WorkspaceWorkSource | undefined,
  ) => Promise<WorkspaceWorkSource | undefined>,
) {
  const read = Object.getOwnPropertyDescriptor(WorkspaceObject.prototype, 'workspaceWorkSource')
  let reads = 0
  return vi
    .spyOn(WorkspaceObject.prototype, 'workspaceWorkSource')
    .mockImplementation(async function (this: WorkspaceObject, input) {
      if (input.messageId !== messageId) return read?.value.call(this, input)
      reads += 1
      const current = reads
      return intercept(current, await read?.value.call(this, input))
    })
}

describe('work operations that never reach the harness', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('completes the original answer after a follow-up loses a revision race', async () => {
    const { agentId, workspaceId, model, request } = await setup('競合した追記')
    const work = await exports.default.startWork(request)
    await expect.poll(() => model.calls, { timeout: 15_000 }).toBe(1)
    const spy = interceptWorkSource(request.sourceMessageId, async (read, source) => {
      if (read === 2) {
        await management
          .prepare('UPDATE works SET revision = revision + 1 WHERE work_id = ?')
          .bind(work.workId)
          .run()
      }
      return source
    })
    await expect(
      Promise.resolve(
        exports.default.followUpWork(workspaceId, work.workId, {
          requestId: 'lost-follow-up',
          content: '追記',
          mode: 'followUp',
        }),
      ),
    ).rejects.toThrow('work_conflict')
    spy.mockRestore()
    expect(await awaitedRequest(agentId, work.workId)).toBe(`work-${work.workId}`)
    model.open = true
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
  }, 60_000)

  it('returns to paused when a resume cannot be submitted', async () => {
    const { workspaceId, model, request } = await setup('再開の失敗')
    const work = await exports.default.startWork(request)
    await expect.poll(() => model.calls, { timeout: 15_000 }).toBe(1)
    await exports.default.pauseWork(workspaceId, work.workId, { requestId: 'pause' })
    model.open = true
    rejectNext('submitWorkMessage')
    await expect(
      Promise.resolve(
        exports.default.resumeWork(workspaceId, work.workId, { requestId: 'resume-lost' }),
      ),
    ).rejects.toThrow('submission_unavailable')
    expect((await getWork(management, work.workId))?.status).toBe('paused')
    await exports.default.resumeWork(workspaceId, work.workId, { requestId: 'resume-again' })
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
  }, 60_000)

  it('stays failed and retryable when a retry cannot be submitted', async () => {
    const { workspaceId, model, request } = await setup('再試行の失敗')
    model.open = true
    rejectNext('submitWorkInput')
    await expect(Promise.resolve(exports.default.startWork(request))).rejects.toThrow(
      'submission_unavailable',
    )
    const listed = (await exports.default.listWorks(workspaceId))[0]
    expect(listed?.status).toBe('failed')
    const workId = listed?.workId ?? ''
    rejectNext('submitWorkMessage')
    await expect(
      Promise.resolve(exports.default.retryWork(workspaceId, workId, { requestId: 'retry-lost' })),
    ).rejects.toThrow('submission_unavailable')
    expect(await getWork(management, workId)).toMatchObject({
      status: 'failed',
      error: 'submission_unavailable',
    })
    await exports.default.retryWork(workspaceId, workId, { requestId: 'retry-again' })
    await expect
      .poll(async () => (await getWork(management, workId))?.status, { timeout: 20_000 })
      .toBe('completed')
  }, 60_000)

  it('replays an accepted follow-up as success after its receipt write fails', async () => {
    const { workspaceId, model, request } = await setup('受領記録の失敗')
    const work = await exports.default.startWork(request)
    await expect.poll(() => model.calls, { timeout: 15_000 }).toBe(1)
    const followUp = { requestId: 'accepted', content: '追記', mode: 'followUp' as const }
    // Fails the first read after admission, before the operation is recorded as finished.
    const submit = Reflect.get(WorkObject.prototype, 'submitWorkMessage')
    Object.defineProperty(WorkObject.prototype, 'submitWorkMessage', {
      configurable: true,
      async value(this: WorkObject, ...args: unknown[]) {
        Reflect.deleteProperty(WorkObject.prototype, 'submitWorkMessage')
        await Reflect.apply(submit, this, args)
        throw new Error('management_unavailable')
      },
    })
    await expect(
      Promise.resolve(exports.default.followUpWork(workspaceId, work.workId, followUp)),
    ).rejects.toThrow('management_unavailable')
    model.open = true
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    expect(model.calls).toBe(2)
    expect((await exports.default.followUpWork(workspaceId, work.workId, followUp)).workId).toBe(
      work.workId,
    )
  }, 60_000)

  it('keeps waiting for the follow-up when the start request is replayed', async () => {
    const { agentId, workspaceId, model, request } = await setup('開始の再送')
    const work = await exports.default.startWork(request)
    await expect.poll(() => model.calls, { timeout: 15_000 }).toBe(1)
    await exports.default.followUpWork(workspaceId, work.workId, {
      requestId: 'replayed-follow-up',
      content: '追記',
      mode: 'followUp',
    })
    expect((await getWork(management, work.workId))?.submissionId).toBe(work.submissionId)
    await exports.default.startWork(request)
    expect(await awaitedRequest(agentId, work.workId)).toBe('replayed-follow-up')
    model.open = true
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    expect(model.calls).toBe(2)
    expect((await getWork(management, work.workId))?.reportText).toBe('回答2')
  }, 60_000)
})

describe('work room projection', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('lists work whose authority was lost before it started', async () => {
    const { workspaceId, request } = await setup('開始前の失効')
    interceptWorkSource(request.sourceMessageId, async (read, source) =>
      read > 1 && source !== undefined ? { ...source, status: 'archived' } : source,
    )
    const work = await exports.default.startWork(request)
    expect(work).toMatchObject({ status: 'failed', error: 'work_unauthorized' })
    expect((await exports.default.listWorks(workspaceId)).map((item) => item.workId)).toEqual([
      work.workId,
    ])
  }, 60_000)

  it('backfills work that predates the room link table once', async () => {
    const { workspaceId, model, request } = await setup('既存の作業')
    model.open = true
    const work = await exports.default.startWork(request)
    await expect
      .poll(async () => (await getWork(management, work.workId))?.status, { timeout: 20_000 })
      .toBe('completed')
    const room = env.AGENTS.getByName(workspaceObjectName(workspaceId))
    await runInDurableObject(room, async (_instance, state) => {
      state.storage.sql.exec('DELETE FROM workspace_work_links')
      state.storage.kv.delete('workspace:workLinksBackfilled')
    })
    expect(await exports.default.listWorks(workspaceId)).toMatchObject([
      { workId: work.workId, status: 'completed' },
    ])
    await runInDurableObject(room, async (_instance, state) => {
      state.storage.sql.exec('DELETE FROM workspace_work_links')
    })
    expect(await exports.default.listWorks(workspaceId)).toEqual([])
  }, 60_000)
})
