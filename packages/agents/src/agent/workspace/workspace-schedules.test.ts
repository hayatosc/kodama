import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { WorkspaceObject } from './object.ts'
import { management, newAgentId, seedOnce, updateSettings } from '../../testing/management.ts'
import { isMemoryAgentRequest, requestBody, textResponse } from '../../testing/model.ts'
import { getWork, getWorkByRequest } from '../../control-plane/work.repository.ts'
import { WorkObject } from '../work/object.ts'
import { updateAgentStatus, updateAgentVersions } from '../../testing/test-db.repository.ts'

beforeAll(seedOnce)

describe('workspace work schedules', () => {
  it('runs durable occurrences once, reports latest outcome and keeps commands idempotent', async () => {
    const research = await newAgentId()
    await updateAgentVersions(management, {
      agentId: research,
      currentVersion: 1,
      appliedVersion: 1,
    })
    await updateSettings(research, { tools: ['current_time'] })
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '定期室',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
      requestId: uuidv7(),
      content: '定期確認をお願いします',
    })
    const bodies: string[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      bodies.push(body)
      return textResponse('定期確認の結果です')
    })
    try {
      const create = {
        requestId: 'schedule-create-1',
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '定期確認作業',
        context: '毎回確認する',
        everySeconds: 60,
        startAt: Date.now() + 60_000,
        maxExecutions: 2,
      }
      const created = await exports.default.createWorkSchedule(create)
      expect(created).toMatchObject({ state: 'active', executions: 0, maxExecutions: 2 })
      expect(created.nextDue).toBeGreaterThan(Date.now())
      expect(await exports.default.createWorkSchedule(create)).toMatchObject({
        scheduleId: created.scheduleId,
      })
      await expect(
        Promise.resolve(exports.default.createWorkSchedule({ ...create, title: '別の作業' })),
      ).rejects.toThrow()

      const stub = env.AGENTS.getByName(workspaceObjectName(room.workspaceId))
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec(
          'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id = ?',
          Date.now() - 1,
          created.scheduleId,
        )
      })
      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
      })
      await expect
        .poll(async () => {
          const schedules = await exports.default.listWorkSchedules(room.workspaceId)
          return schedules[0]?.latestWorkId
        })
        .toBeTruthy()
      const afterFirst = (await exports.default.listWorkSchedules(room.workspaceId))[0]
      expect(afterFirst).toMatchObject({ state: 'active', executions: 1 })
      expect(afterFirst?.nextDue).toBeGreaterThan(Date.now())
      const latest = await getWork(management, afterFirst?.latestWorkId ?? '')
      await expect
        .poll(async () => (await getWork(management, afterFirst?.latestWorkId ?? ''))?.status, {
          timeout: 20_000,
        })
        .toBe('completed')
      expect(latest?.workspaceId).toBe(room.workspaceId)

      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
      })
      expect((await exports.default.listWorkSchedules(room.workspaceId))[0]).toMatchObject({
        executions: 1,
      })
      expect(bodies.some((body) => body.includes('Work: 定期確認作業'))).toBe(true)

      const paused = await exports.default.controlWorkSchedule(
        room.workspaceId,
        created.scheduleId,
        {
          requestId: 'cmd-pause',
          action: 'pause',
        },
      )
      expect(paused.state).toBe('paused')
      const resumed = await exports.default.controlWorkSchedule(
        room.workspaceId,
        created.scheduleId,
        {
          requestId: 'cmd-resume',
          action: 'resume',
        },
      )
      expect(resumed.state).toBe('active')
      const replayPause = await exports.default.controlWorkSchedule(
        room.workspaceId,
        created.scheduleId,
        { requestId: 'cmd-pause', action: 'pause' },
      )
      expect(replayPause.state).toBe('active')
      const cancelled = await exports.default.controlWorkSchedule(
        room.workspaceId,
        created.scheduleId,
        { requestId: 'cmd-cancel', action: 'cancel' },
      )
      expect(cancelled.state).toBe('cancelled')
      const second = await exports.default.createWorkSchedule({
        ...create,
        requestId: 'schedule-cap-1',
        title: '上限確認作業',
        maxExecutions: 1,
        startAt: Date.now() + 60_000,
      })
      const lastDue = Date.now() - 1
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec(
          'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id = ?',
          lastDue,
          second.scheduleId,
        )
      })
      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
      })
      const exhausted = (await exports.default.listWorkSchedules(room.workspaceId)).find(
        (item) => item.scheduleId === second.scheduleId,
      )
      expect(exhausted).toMatchObject({ state: 'exhausted', executions: 1 })
      expect(exhausted?.nextDue).toBeUndefined()
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec(
          "UPDATE workspace_work_schedules SET state = 'active', next_due = ?, executions = 0, latest_request_id = NULL, latest_work_id = NULL WHERE schedule_id = ?",
          lastDue,
          second.scheduleId,
        )
      })
      await updateAgentStatus(management, { agentId: research, status: 'paused' })
      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
      })
      await updateAgentStatus(management, { agentId: research, status: 'active' })
      expect(
        (await exports.default.listWorkSchedules(room.workspaceId)).find(
          (item) => item.scheduleId === second.scheduleId,
        ),
      ).toMatchObject({ state: 'exhausted', executions: 1, latestWorkId: exhausted?.latestWorkId })
      const third = await exports.default.createWorkSchedule({
        ...create,
        requestId: 'schedule-archive-1',
        title: '退室停止作業',
        maxExecutions: 2,
        startAt: Date.now() + 60_000,
      })
      await exports.default.archiveWorkspace(room.workspaceId, { requestId: uuidv7() })
      expect(
        (await exports.default.listWorkSchedules(room.workspaceId)).find(
          (item) => item.scheduleId === third.scheduleId,
        )?.state,
      ).toBe('suspended')
      await exports.default.restoreWorkspace(room.workspaceId, { requestId: uuidv7() })
      expect(
        (await exports.default.listWorkSchedules(room.workspaceId)).find(
          (item) => item.scheduleId === third.scheduleId,
        )?.state,
      ).toBe('suspended')
    } finally {
      fetchSpy.mockRestore()
    }
  }, 90_000)

  it('recovers failed occurrences and enforces schedule admission limits', async () => {
    const research = await newAgentId()
    await updateAgentVersions(management, {
      agentId: research,
      currentVersion: 1,
      appliedVersion: 1,
    })
    await updateSettings(research, { tools: ['current_time'] })
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '回復室',
      instructions: '',
      memberIds: [research],
    })
    const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
      requestId: uuidv7(),
      content: '定期回復テスト',
    })
    const bodies: string[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('')
      bodies.push(body)
      return textResponse('回復結果です')
    })
    try {
      const base = {
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '回復作業',
        context: '',
        everySeconds: 60,
        maxExecutions: 2,
      }
      await expect(
        Promise.resolve(
          exports.default.createWorkSchedule({
            ...base,
            requestId: 'past-start',
            startAt: Date.now() - 1000,
          }),
        ),
      ).rejects.toThrow()

      const uploaded = await exports.default.uploadWorkspaceFile(room.workspaceId, {
        requestId: uuidv7(),
        filename: 'short.txt',
        mediaType: 'text/plain',
        bytes: new Uint8Array([1, 2, 3]),
      })
      const replayFile = await exports.default.uploadWorkspaceFile(room.workspaceId, {
        requestId: uuidv7(),
        filename: 'replay.txt',
        mediaType: 'text/plain',
        bytes: new Uint8Array([7, 8, 9]),
      })
      const replayPayload = {
        ...base,
        requestId: 'replay-deleted-file',
        startAt: Date.now() + 60_000,
        inputIds: [replayFile.fileId],
      }
      const withFile = await exports.default.createWorkSchedule(replayPayload)
      await exports.default.deleteWorkspaceFile(room.workspaceId, {
        requestId: uuidv7(),
        fileId: replayFile.fileId,
      })
      expect(await exports.default.createWorkSchedule(replayPayload)).toMatchObject({
        scheduleId: withFile.scheduleId,
      })
      const raceFile = await exports.default.uploadWorkspaceFile(room.workspaceId, {
        requestId: uuidv7(),
        filename: 'race.txt',
        mediaType: 'text/plain',
        bytes: new Uint8Array([4, 5, 6]),
      })
      const deadline = Date.now() + 60_000
      const clock = vi.spyOn(Date, 'now')
      const delayedInputs = vi
        .spyOn(WorkspaceObject.prototype, 'workspaceResolveWorkInputs')
        .mockImplementationOnce(async () => {
          clock.mockReturnValue(deadline)
          return [raceFile]
        })
      try {
        await expect(
          Promise.resolve(
            exports.default.createWorkSchedule({
              ...base,
              requestId: 'expires-during-validation',
              startAt: deadline,
              inputIds: [raceFile.fileId],
            }),
          ),
        ).rejects.toThrow('work_schedule_start_expired')
      } finally {
        delayedInputs.mockRestore()
        clock.mockRestore()
      }
      const raceSchedule = await exports.default.createWorkSchedule({
        ...base,
        requestId: 'race-cancel',
        startAt: Date.now() + 60_000,
        maxExecutions: 1,
        inputIds: [raceFile.fileId],
      })
      const stub = env.AGENTS.getByName(workspaceObjectName(room.workspaceId))
      const raceDue = Date.now() - 1
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec(
          'UPDATE workspace_files SET expires_at = ? WHERE file_id = ?',
          Date.now() + 30_000,
          uploaded.fileId,
        )
        state.storage.sql.exec(
          'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id = ?',
          raceDue,
          raceSchedule.scheduleId,
        )
      })
      let startedResolve: (() => void) | undefined
      const started = new Promise<void>((resolve) => {
        startedResolve = resolve
      })
      let releaseResolve: (() => void) | undefined
      const release = new Promise<void>((resolve) => {
        releaseResolve = resolve
      })
      const inputSpy = vi
        .spyOn(WorkspaceObject.prototype, 'workspaceResolveWorkInputs')
        .mockImplementation(async () => {
          startedResolve?.()
          await release
          return [raceFile]
        })
      try {
        await runInDurableObject(stub, async (instance) => {
          const alarm = instance.alarm()
          try {
            await started
            await instance.workspaceControlWorkSchedule(raceSchedule.scheduleId, {
              requestId: 'race-cancel-command',
              action: 'cancel',
            })
          } finally {
            releaseResolve?.()
          }
          await alarm
        })
      } finally {
        releaseResolve?.()
        inputSpy.mockRestore()
      }
      const cancelled = (await exports.default.listWorkSchedules(room.workspaceId)).find(
        (item) => item.scheduleId === raceSchedule.scheduleId,
      )
      expect(cancelled).toMatchObject({ state: 'cancelled', executions: 0 })
      expect(
        await getWorkByRequest(
          management,
          room.workspaceId,
          `work-schedule-${raceSchedule.scheduleId}-${raceDue}`,
        ),
      ).toBeUndefined()
      await expect(
        Promise.resolve(
          exports.default.createWorkSchedule({
            ...base,
            requestId: 'expired-file',
            startAt: Date.now() + 60_000,
            inputIds: [uploaded.fileId],
          }),
        ),
      ).rejects.toThrow()

      const created = await exports.default.createWorkSchedule({
        ...base,
        requestId: 'recover-create',
        startAt: Date.now() + 60_000,
      })
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec(
          'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id = ?',
          Date.now() - 1,
          created.scheduleId,
        )
      })
      let injected = false
      const originalLink: unknown = Object.getOwnPropertyDescriptor(
        WorkspaceObject.prototype,
        'workspaceLinkWork',
      )?.value
      if (typeof originalLink !== 'function') throw new TypeError('workspaceLinkWork missing')
      const linkSpy = vi
        .spyOn(WorkspaceObject.prototype, 'workspaceLinkWork')
        .mockImplementation(async function (this: WorkspaceObject, link) {
          if (!injected && link.status === 'running') {
            injected = true
            throw new Error('transient link failure')
          }
          return Reflect.apply(originalLink, this, [link])
        })
      try {
        await runInDurableObject(stub, async (instance) => {
          await instance.alarm()
        })
        expect(injected).toBe(true)
        await expect
          .poll(
            async () => {
              const listed = (await exports.default.listWorkSchedules(room.workspaceId)).find(
                (item) => item.scheduleId === created.scheduleId,
              )
              if (listed?.latestWorkId === undefined) return undefined
              return (await getWork(management, listed.latestWorkId))?.status
            },
            { timeout: 20_000 },
          )
          .toBe('completed')
      } finally {
        linkSpy.mockRestore()
      }
      const recovered = (await exports.default.listWorkSchedules(room.workspaceId)).find(
        (item) => item.scheduleId === created.scheduleId,
      )
      expect(recovered?.executions).toBe(1)
      expect(bodies.filter((body) => body.includes('Work: 回復作業'))).toHaveLength(1)

      const secondSchedule = await exports.default.createWorkSchedule({
        ...base,
        requestId: 'resume-race-second',
        startAt: Date.now() + 60_000,
      })
      for (const scheduleId of [created.scheduleId, secondSchedule.scheduleId]) {
        const paused = await exports.default.controlWorkSchedule(room.workspaceId, scheduleId, {
          requestId: `resume-race-pause-${scheduleId}`,
          action: 'pause',
        })
        expect(paused.state).toBe('paused')
      }
      const results = await Promise.allSettled(
        [created.scheduleId, secondSchedule.scheduleId].map((scheduleId) =>
          Promise.resolve(
            exports.default.controlWorkSchedule(room.workspaceId, scheduleId, {
              requestId: 'resume-race',
              action: 'resume',
            }),
          ),
        ),
      )
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.find((result) => result.status === 'rejected')
      expect(rejected?.status === 'rejected' ? String(rejected.reason) : '').toContain(
        'work_schedule_conflict',
      )
      const listed = await exports.default.listWorkSchedules(room.workspaceId)
      expect(
        listed
          .filter((item) =>
            [created.scheduleId, secondSchedule.scheduleId].includes(item.scheduleId),
          )
          .filter((item) => item.state === 'active'),
      ).toHaveLength(1)

      const pausedSchedule = await exports.default.createWorkSchedule({
        ...base,
        requestId: 'pause-queued-recovery',
        startAt: Date.now() + 60_000,
        title: '一時停止回復作業',
      })
      const dueAt = Date.now() - 1
      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec(
          'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id = ?',
          dueAt,
          pausedSchedule.scheduleId,
        )
      })
      let failures = 0
      const originalStart: unknown = Object.getOwnPropertyDescriptor(
        WorkObject.prototype,
        'startWork',
      )?.value
      if (typeof originalStart !== 'function') throw new TypeError('startWork missing')
      const failSpy = vi
        .spyOn(WorkObject.prototype, 'startWork')
        .mockImplementation(async function (this: WorkObject, workId: string) {
          if (failures < 2) {
            failures += 1
            throw new Error('transient start failure')
          }
          return Reflect.apply(originalStart, this, [workId])
        })
      try {
        await runInDurableObject(stub, async (instance) => {
          await instance.alarm()
        })
        expect(failures).toBe(2)
      } finally {
        failSpy.mockRestore()
      }
      const requestId = `work-schedule-${pausedSchedule.scheduleId}-${dueAt}`
      const queuedWork = await getWorkByRequest(management, room.workspaceId, requestId)
      expect(queuedWork?.status).toBe('queued')
      const pausedQueued = await exports.default.controlWorkSchedule(
        room.workspaceId,
        pausedSchedule.scheduleId,
        { requestId: 'pause-queued-command', action: 'pause' },
      )
      expect(pausedQueued.state).toBe('paused')
      expect(pausedQueued.nextDue).toBeUndefined()
      await exports.default.controlWorkSchedule(room.workspaceId, pausedSchedule.scheduleId, {
        requestId: 'resume-queued-command',
        action: 'resume',
      })
      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
      })
      await expect
        .poll(async () => (await getWork(management, queuedWork?.workId ?? ''))?.status, {
          timeout: 20_000,
        })
        .toBe('completed')
      const resumed = (await exports.default.listWorkSchedules(room.workspaceId)).find(
        (item) => item.scheduleId === pausedSchedule.scheduleId,
      )
      expect(resumed?.latestWorkId).toBe(queuedWork?.workId)
      expect(resumed?.executions).toBe(1)

      await runInDurableObject(stub, async (_instance, state) => {
        state.storage.sql.exec(
          'UPDATE workspace_work_schedules SET next_due = ?, executions = 0, latest_request_id = NULL, latest_work_id = NULL WHERE schedule_id = ?',
          dueAt,
          pausedSchedule.scheduleId,
        )
      })
      await exports.default.controlWorkSchedule(room.workspaceId, pausedSchedule.scheduleId, {
        requestId: 'pause-started-command',
        action: 'pause',
      })
      await exports.default.controlWorkSchedule(room.workspaceId, pausedSchedule.scheduleId, {
        requestId: 'resume-started-command',
        action: 'resume',
      })
      await runInDurableObject(stub, async (instance) => {
        await instance.alarm()
        await instance.alarm()
      })
      const resumedStart = (await exports.default.listWorkSchedules(room.workspaceId)).find(
        (item) => item.scheduleId === pausedSchedule.scheduleId,
      )
      expect(resumedStart).toMatchObject({ executions: 1, latestWorkId: queuedWork?.workId })
      expect(resumedStart?.nextDue).toBeGreaterThan(Date.now())

      const concurrentSchedule = await exports.default.createWorkSchedule({
        ...base,
        requestId: 'resume-concurrent-create',
        startAt: Date.now() + 60_000,
      })
      await exports.default.controlWorkSchedule(room.workspaceId, concurrentSchedule.scheduleId, {
        requestId: 'resume-concurrent-pause',
        action: 'pause',
      })
      const resumeRequests = ['resume-concurrent-a', 'resume-concurrent-b'].map((requestId) => ({
        requestId,
        action: 'resume' as const,
      }))
      const resumeStates = await runInDurableObject(stub, async (instance) =>
        Promise.all(
          resumeRequests.map(
            async (request) =>
              (await instance.workspaceControlWorkSchedule(concurrentSchedule.scheduleId, request))
                .state,
          ),
        ),
      )
      expect(resumeStates).toEqual(['active', 'active'])
      await exports.default.controlWorkSchedule(room.workspaceId, concurrentSchedule.scheduleId, {
        requestId: 'resume-concurrent-pause-after',
        action: 'pause',
      })
      for (const request of resumeRequests) {
        const replayed = await exports.default.controlWorkSchedule(
          room.workspaceId,
          concurrentSchedule.scheduleId,
          request,
        )
        expect(replayed.state).toBe('paused')
      }
    } finally {
      fetchSpy.mockRestore()
    }
  }, 120_000)

  it('keeps a wake when the management store fails and waits for a pending agent update', async () => {
    const research = await newAgentId()
    await updateAgentVersions(management, {
      agentId: research,
      currentVersion: 1,
      appliedVersion: 1,
    })
    await updateSettings(research, { tools: ['current_time'] })
    const settled = { agentId: research, currentVersion: 2, appliedVersion: 2 }
    const pending = { ...settled, appliedVersion: 1 }
    await updateAgentVersions(management, settled)
    const room = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '定期復旧室',
      instructions: '',
      memberIds: [research],
    })
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_input, init) =>
        textResponse(isMemoryAgentRequest(requestBody(init)) ? '' : '定期確認の結果です'),
      )
    try {
      const sent = await exports.default.sendWorkspaceMessage(room.workspaceId, {
        requestId: uuidv7(),
        content: '定期復旧をお願いします',
        mentions: [research],
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(room.workspaceId)).turns[0]?.state,
          { timeout: 15_000 },
        )
        .toBe('completed')
      const created = await exports.default.createWorkSchedule({
        requestId: 'schedule-outage',
        workspaceId: room.workspaceId,
        sourceMessageId: sent.message.messageId,
        assigneeAgentId: research,
        title: '定期復旧作業',
        context: '',
        everySeconds: 3600,
        startAt: Date.now() + 60_000,
        maxExecutions: 2,
      })
      const stub = env.AGENTS.getByName(workspaceObjectName(room.workspaceId))
      const due = Date.now() - 1
      const runDue = () =>
        runInDurableObject(stub, async (instance, state) => {
          state.storage.sql.exec(
            'UPDATE workspace_work_schedules SET next_due = ? WHERE schedule_id = ?',
            due,
            created.scheduleId,
          )
          state.storage.sql.exec(
            'UPDATE kodama_workspace_extraction SET enqueued_through = pending_through',
          )
          await state.storage.deleteAlarm()
          await instance.alarm()
          return state.storage.getAlarm()
        })
      await management.prepare('ALTER TABLE agents RENAME TO agents_unavailable').run()
      try {
        expect(await runDue()).toBeGreaterThan(Date.now())
      } finally {
        await management.prepare('ALTER TABLE agents_unavailable RENAME TO agents').run()
      }
      await updateAgentVersions(management, pending)
      expect(await runDue()).toBeGreaterThan(Date.now())
      expect((await exports.default.listWorkSchedules(room.workspaceId))[0]).toMatchObject({
        state: 'active',
        executions: 0,
      })
      await updateAgentVersions(management, settled)
      // The next update begins only once the occurrence has already been admitted.
      const start = Reflect.get(WorkObject.prototype, 'startWork')
      const race = vi.spyOn(WorkObject.prototype, 'startWork').mockImplementation(async function (
        this: WorkObject,
        ...args
      ) {
        await updateAgentVersions(management, pending)
        return Reflect.apply(start, this, args)
      })
      try {
        expect(await runDue()).toBeGreaterThan(Date.now())
      } finally {
        race.mockRestore()
      }
      expect((await exports.default.listWorkSchedules(room.workspaceId))[0]).toMatchObject({
        state: 'active',
        executions: 0,
      })
      const [waiting] = await exports.default.listWorks(room.workspaceId)
      expect(waiting?.status).toBe('queued')
      await updateAgentVersions(management, settled)
      // The next attempt marks the work running, then loses its room link as another update begins.
      const descriptor = Object.getOwnPropertyDescriptor(
        WorkspaceObject.prototype,
        'workspaceLinkWork',
      )
      if (descriptor === undefined) throw new TypeError('workspaceLinkWork missing')
      const publishLink: WorkspaceObject['workspaceLinkWork'] = descriptor.value
      let interrupted = false
      const link = vi
        .spyOn(WorkspaceObject.prototype, 'workspaceLinkWork')
        .mockImplementation(async function (this: WorkspaceObject, input) {
          if (interrupted || input.workId !== waiting?.workId || input.status !== 'running') {
            return publishLink.call(this, input)
          }
          interrupted = true
          await updateAgentVersions(management, pending)
          throw new Error('workspace_link_unavailable')
        })
      try {
        expect(await runDue()).toBeGreaterThan(Date.now())
        expect(interrupted).toBe(true)
      } finally {
        link.mockRestore()
      }
      expect((await exports.default.listWorkSchedules(room.workspaceId))[0]).toMatchObject({
        state: 'active',
        executions: 0,
      })
      expect((await getWork(management, waiting?.workId ?? ''))?.status).toBe('running')
      await updateAgentVersions(management, settled)
      await runDue()
      const ran = (await exports.default.listWorkSchedules(room.workspaceId))[0]
      expect(ran).toMatchObject({ state: 'active', executions: 1, latestWorkId: waiting?.workId })
      await expect
        .poll(async () => (await getWork(management, ran?.latestWorkId ?? ''))?.status, {
          timeout: 20_000,
        })
        .toBe('completed')
    } finally {
      fetchSpy.mockRestore()
    }
  }, 60_000)
})
