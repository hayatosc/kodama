import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { COMPACT_AFTER_TURN_7, FILLER, headOf, mockModel, say } from '../../testing/conversation.ts'
import { withHarness } from '../../testing/harness.ts'
import { wakeInbox } from '../../testing/inbox.ts'
import { busyForNewSessionError } from '../inbox.service.ts'
import { dispatchSchedules, mutateSchedule, rearmScheduling } from './scheduling.service.ts'
import { recordNotification } from '../notifications.service.ts'
import { EXTENSION_RETENTION_MS } from '../../contracts.ts'
import { describe, expect, it, vi } from 'vite-plus/test'
import { management, newAgentId, updateSettings } from '../../testing/management.ts'
import {
  invokeTool,
  useMockModel,
  waitForAnswer,
  waitForAssistantText,
  waitForScheduledRun,
} from '../../testing/rpc.ts'
import { requestBody, textResponse, toolCallResponse } from '../../testing/model.ts'
import { openLocalDb } from '../local-db/local.ts'
import {
  listReservations,
  insertReservation,
  claimOccurrence,
  getReservation,
  MAX_FOLLOWUP_HOPS,
  MAX_SCHEDULE_EXECUTIONS,
  settleOccurrence,
  updateReservation,
  rekeyOccurrence,
  markAdmissionStarted,
} from '../local-db/scheduled-tasks.repository.ts'
import { isKnownUrl, markContact } from '../local-db/external-data.repository.ts'
import { setAlarm } from '../runtime/alarms.ts'
import { createScheduleTools } from '../../tools/scheduled-tasks.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  listAllNotifications,
  listAllScheduledOccurrences,
  listAllUsage,
  listScheduledOccurrencesByTask,
  updateAgentStatus,
  updateAllScheduledTasksState,
  updateNotificationsExpiresAt,
  updateResetScheduledOccurrencesDispatching,
  updateScheduledOccurrencesAdmissionAttempts,
  updateScheduledOccurrencesAttemptsRetry,
  updateScheduledOccurrencesRetryAt,
  updateScheduledTaskHop,
  updateScheduledTaskHopAndRule,
} from '../../testing/test-db.repository.ts'

useMockModel()

async function enabled() {
  const id = await newAgentId()
  await updateSettings(id, {
    toolPolicy: {
      schedule_task: 'allow',
      update_scheduled_task: 'allow',
      cancel_scheduled_task: 'allow',
    },
    tools: [
      'schedule_task',
      'list_scheduled_tasks',
      'update_scheduled_task',
      'cancel_scheduled_task',
      'send_outbox',
    ],
    memoryPolicy: { remember: true, extract: false },
  })
  return id
}

async function rows(id: string) {
  return runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) =>
    listReservations(await openLocalDb(state.storage)),
  )
}

async function due(
  id: string,
  recurring = false,
  instruction = 'Read https://example.org/scheduled-only',
) {
  return runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const start = Date.now() - 3_600_000
    const task = insertReservation(
      local,
      {
        sourceTask: crypto.randomUUID(),
        sourceEntry: 1,
        arguments: '{}',
        instruction,
        rule: recurring ? { kind: 'interval', start, every: 60_000 } : { kind: 'once', start },
        nextDue: start,
      },
      start - 1000,
    )
    await setAlarm(state.storage, 'schedule', Date.now() + 60_000)
    return task
  })
}

it('stops a recurring reservation at its durable lifetime limit even after edits', async () => {
  const id = await enabled()
  const task = await due(id, true)
  await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
    const db = await openLocalDb(state.storage)
    for (let i = 0; i < MAX_SCHEDULE_EXECUTIONS; i++) {
      const row = getReservation(db, task.id)
      if (!row?.nextDue) throw new Error('Missing next occurrence')
      const occurrence = claimOccurrence(db, row, row.nextDue, row.nextDue + 60_000, Date.now())
      if (i === MAX_SCHEDULE_EXECUTIONS - 1) {
        expect(() =>
          updateReservation(db, task.id, { action: 'resume', nextDue: Date.now() + 60_000 }),
        ).toThrow('schedule_execution_limit')
      } else if (i === 50)
        updateReservation(db, task.id, { instruction: 'Updated', rule: row.rule })
      settleOccurrence(db, occurrence, 'done', Date.now())
    }
    expect(getReservation(db, task.id)).toMatchObject({ state: 'completed', nextDue: null })
  })
})

async function wake(id: string) {
  await runInDurableObject(env.AGENTS.getByName(id), async (instance, state) => {
    await setAlarm(state.storage, 'schedule', Date.now() - 1)
    await instance.alarm()
  })
}

it('routes a schedule request by tool name even with extra model arguments', async () => {
  const id = await enabled()
  vi.mocked(fetch).mockImplementationOnce(async () =>
    toolCallResponse({
      name: 'schedule_task',
      arguments: {
        schedule: { kind: 'once', delay_seconds: 600 },
        instruction: 'Check the report',
        operation: 'list',
      },
    }),
  )
  await say(id, 'schedule', 'Schedule a check')
  expect((await rows(id)).tasks).toMatchObject([{ instruction: 'Check the report' }])
})

it('uses the existing schedule alarm for idle inbox retention without waking the model', async () => {
  const id = await enabled()
  await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const now = Date.now()
    recordNotification(
      local,
      {
        source: 'contact',
        sourceId: 'retention',
        outcome: 'succeeded',
        summary: 'Completed.',
        artifactIds: [],
      },
      now,
    )
    await rearmScheduling(local, state.storage)
    expect(await state.storage.get('kodama:alarm:schedule')).toBe(now + EXTENSION_RETENTION_MS)
    updateNotificationsExpiresAt(local.sql, { expiresAt: now - 1 })
  })
  await wake(id)
  await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    expect(listAllNotifications(local.sql)).toEqual([])
    expect(await state.storage.get('kodama:alarm:schedule')).toBeUndefined()
  })
  expect(fetch).not.toHaveBeenCalled()
})

it('notifies model failure with a fixed summary and leaves a recurring definition active', async () => {
  const id = await enabled()
  await due(id, true)
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        error: { message: 'private provider detail', type: 'invalid_request_error' },
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    ),
  )
  await wake(id)
  await expect
    .poll(async () => (await exports.default.notifications(id)).notifications[0]?.outcome)
    .toBe('failed')
  expect((await rows(id)).tasks[0]?.state).toBe('active')
  const inbox = await exports.default.notifications(id)
  expect(JSON.stringify(inbox)).not.toContain('private provider detail')
  expect(inbox.notifications).toHaveLength(1)
  await wake(id)
  expect((await exports.default.notifications(id)).notifications).toHaveLength(1)
})

it('global cancellation notifies the execution once but preserves future reservations', async () => {
  const id = await enabled()
  await due(id, true)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
    started.resolve()
    if (init?.signal) {
      const signal = init.signal
      return Promise.race([
        finish.promise,
        new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        }),
      ])
    }
    return finish.promise
  })
  try {
    await wake(id)
    await started.promise
    expect((await exports.default.notifications(id)).notifications).toEqual([])
    await exports.default.cancel(id)
    await expect
      .poll(async () => (await exports.default.notifications(id)).notifications[0]?.outcome)
      .toBe('cancelled')
    expect((await rows(id)).tasks[0]?.state).toBe('active')
    await wake(id)
    expect((await exports.default.notifications(id)).notifications).toHaveLength(1)
  } finally {
    finish.resolve(textResponse('Late answer'))
  }
})

describe('agent-managed reservations', () => {
  it('paginates complete reservations by serialized size and resumes after the last returned task', async () => {
    const id = await enabled()
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const local = await openLocalDb(state.storage)
      const start = Date.now() + 3_600_000
      for (const instruction of ['集'.repeat(16_000), '\u0001'.repeat(16_000)]) {
        insertReservation(
          local,
          {
            sourceTask: crypto.randomUUID(),
            sourceEntry: 1,
            arguments: '{}',
            instruction,
            rule: { kind: 'once', start },
            nextDue: start,
          },
          Date.now(),
        )
      }
    })
    const { tasks } = await rows(id)
    expect(tasks).toHaveLength(2)
    const cursor = tasks[0]?.taskId
    expect(JSON.parse(await invokeTool(id, 'list_scheduled_tasks', {}))).toEqual({
      tasks: tasks.slice(0, 1),
      nextCursor: cursor,
    })
    expect(JSON.parse(await invokeTool(id, 'list_scheduled_tasks', { cursor }))).toEqual({
      tasks: tasks.slice(1),
    })
  })

  it('returns complete creation and update receipts for long instructions without duplicating the request', async () => {
    const id = await enabled()
    const instruction = '表'.repeat(16_000)
    const created: unknown = JSON.parse(
      await invokeTool(id, 'schedule_task', {
        schedule: { kind: 'once', delay_seconds: 3600 },
        instruction,
      }),
    )
    const taskId = (await rows(id)).tasks[0]?.taskId
    expect(created).toMatchObject({ id: taskId, instruction })
    expect(created).not.toHaveProperty('arguments')
    const edited: unknown = JSON.parse(
      await invokeTool(id, 'update_scheduled_task', {
        task_id: taskId,
        action: 'edit',
        instruction: '変更後',
      }),
    )
    expect(edited).toMatchObject({ status: 'updated', task: { id: taskId, instruction: '変更後' } })
    expect(edited).not.toHaveProperty('task.arguments')
  })

  it('creates, lists and cancels through actual model tools even with legacy contact metadata', async () => {
    const id = await enabled()
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      markContact(local, String(ROOT_CONVERSATION_ID), 'legacy', 0)
    })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'schedule_task',
        arguments: {
          schedule: { kind: 'interval', every_seconds: 3600 },
          instruction: 'Summarize updates',
        },
      }),
    )
    await exports.default.sendMessage(id, {
      requestId: 'create',
      content: 'Every hour, summarize updates.',
    })
    await waitForAnswer(id, 'create')
    const task = (await rows(id)).tasks[0]
    expect(task).toMatchObject({ state: 'active', instruction: 'Summarize updates' })
    if (!task) throw new Error('Missing reservation')
    await evictDurableObject(env.AGENTS.getByName(id))
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({ name: 'list_scheduled_tasks', arguments: {} }),
      )
      .mockImplementationOnce(async (_input, init) => {
        expect(requestBody(init)).toContain(task.taskId)
        return textResponse('Listed')
      })
    await exports.default.sendMessage(id, { requestId: 'list', content: 'List reservations.' })
    await waitForAnswer(id, 'list')
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({ name: 'cancel_scheduled_task', arguments: { task_id: task.taskId } }),
    )
    await exports.default.sendMessage(id, { requestId: 'cancel', content: 'Cancel it.' })
    await waitForAnswer(id, 'cancel')
    expect((await rows(id)).tasks[0]?.state).toBe('cancelled')
    expect((await exports.default.notifications(id)).notifications).toEqual([])
  })

  it('accepts delegated creation, update and cancellation of one-time timers', async () => {
    const id = await enabled()
    const taskId = await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const start = Date.now() + 120_000
      return insertReservation(
        await openLocalDb(state.storage),
        {
          sourceTask: 'followup',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Original',
          rule: { kind: 'once', start },
          nextDue: start,
          category: 'followup',
          followupHop: 1,
        },
        Date.now(),
      ).id
    })
    const peer = env.AGENTS.getByName(uuidv7())
    for (const call of [
      {
        name: 'schedule_task',
        arguments: { schedule: { kind: 'once', delay_seconds: 120 }, instruction: 'Peer timer' },
      },
      { name: 'update_scheduled_task', arguments: { task_id: taskId, instruction: 'Changed' } },
      { name: 'cancel_scheduled_task', arguments: { task_id: taskId } },
    ]) {
      let answer = ''
      vi.mocked(fetch)
        .mockImplementationOnce(async () => toolCallResponse(call))
        .mockImplementationOnce(async (_input, init) => {
          answer = requestBody(init)
          return textResponse('Finished')
        })
      await peer.sendTo(id, { requestId: call.name, content: 'Change the timer.' })
      await waitForAnswer(id, call.name)
      expect(answer).not.toContain('schedule_owner_required')
    }
    expect((await rows(id)).tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ instruction: 'Changed', state: 'cancelled' }),
        expect.objectContaining({ instruction: 'Peer timer', state: 'active' }),
      ]),
    )
  })

  it('allows a peer to create recurring schedules and edit and cancel an owner schedule', async () => {
    const id = await enabled()
    const call = {
      name: 'schedule_task',
      arguments: { schedule: { kind: 'interval', every_seconds: 3600 }, instruction: 'Work' },
    }
    vi.mocked(fetch)
      .mockImplementationOnce(async () => toolCallResponse(call))
      .mockImplementationOnce(async (_input, init) => {
        expect(requestBody(init)).toContain('nextDue')
        return textResponse('Scheduled')
      })
    const peer = env.AGENTS.getByName(uuidv7())
    await peer.sendTo(id, {
      requestId: 'peer',
      content: 'Schedule something',
    })
    await waitForAnswer(id, 'peer')
    expect((await rows(id)).tasks).toMatchObject([
      { category: 'schedule', schedule: { kind: 'interval' } },
    ])
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({ ...call, arguments: { ...call.arguments, instruction: 'Owner work' } }),
    )
    await exports.default.sendMessage(id, { requestId: 'owner', content: 'Schedule something' })
    await waitForAnswer(id, 'owner')
    const owner = (await rows(id)).tasks.find((task) => task.instruction === 'Owner work')
    if (!owner) throw new Error('Missing owner reservation')
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'update_scheduled_task',
        arguments: {
          task_id: owner.taskId,
          instruction: 'Updated work',
          schedule: { kind: 'interval', every_seconds: 7200 },
        },
      }),
    )
    await peer.sendTo(id, { requestId: 'edit', content: 'Change the recurring schedule.' })
    await waitForAnswer(id, 'edit')
    const reservation = async () =>
      (await rows(id)).tasks.find((task) => task.taskId === owner.taskId)
    expect(await reservation()).toMatchObject({
      category: 'schedule',
      instruction: 'Updated work',
      schedule: { kind: 'interval', every: 7_200_000 },
      state: 'active',
    })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({ name: 'cancel_scheduled_task', arguments: { task_id: owner.taskId } }),
    )
    await peer.sendTo(id, { requestId: 'cancel', content: 'Cancel the recurring schedule.' })
    await waitForAnswer(id, 'cancel')
    expect((await reservation())?.state).toBe('cancelled')
  })

  it('accepts a peer inbox schedule queued while the receiver is busy', async () => {
    const id = await enabled()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.mocked(fetch)
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return textResponse('Finished the earlier request')
      })
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'schedule_task',
          arguments: {
            schedule: { kind: 'interval', every_seconds: 3600 },
            instruction: 'Inbox work',
          },
        }),
      )
    try {
      await exports.default.sendMessage(id, { requestId: 'busy', content: 'Earlier request' })
      await started.promise
      await exports.default.ingestEvent(id, {
        requestId: 'queued-peer',
        source: 'peer',
        content: 'Check every hour.',
      })
      await wakeInbox(id)
    } finally {
      release.resolve()
    }
    await waitForAnswer(id, 'queued-peer')
    expect((await rows(id)).tasks).toMatchObject([
      { category: 'schedule', instruction: 'Inbox work', schedule: { kind: 'interval' } },
    ])
  })

  it('restores a delegated schedule request after operator approval', async () => {
    const id = await newAgentId()
    await updateSettings(id, { tools: ['schedule_task'], toolPolicy: { schedule_task: 'ask' } })
    const create = async () =>
      toolCallResponse({
        name: 'schedule_task',
        arguments: {
          schedule: { kind: 'interval', every_seconds: 3600 },
          instruction: 'Approved work',
        },
      })
    vi.mocked(fetch).mockImplementationOnce(create)
    await env.AGENTS.getByName(uuidv7()).sendTo(id, {
      requestId: 'ask-peer',
      content: 'Check every hour.',
    })
    await waitForAnswer(id, 'ask-peer')
    expect((await rows(id)).tasks).toHaveLength(0)
    const [pending] = await exports.default.deferredCalls(id)
    if (!pending) throw new Error('Expected pending approval')
    expect(pending).toMatchObject({ toolName: 'schedule_task', state: 'pending' })
    vi.mocked(fetch)
      .mockImplementationOnce(create)
      .mockImplementationOnce(async () => textResponse('Scheduled after approval'))
    await exports.default.resolveDeferredCall(id, {
      approvalId: pending.approvalId,
      decision: 'approve',
    })
    await wakeInbox(id)
    await waitForAssistantText(id, 'Scheduled after approval')
    expect((await rows(id)).tasks).toMatchObject([
      { category: 'schedule', instruction: 'Approved work', schedule: { kind: 'interval' } },
    ])
    expect(await exports.default.deferredCalls(id)).toMatchObject([
      { approvalId: pending.approvalId, state: 'consumed' },
    ])
  })

  async function approvePending(id: string, toolName: string) {
    const pending = (await exports.default.deferredCalls(id)).find(
      (call) => call.toolName === toolName && call.state === 'pending',
    )
    if (!pending) throw new Error(`Missing approval for ${toolName}`)
    await exports.default.resolveDeferredCall(id, {
      approvalId: pending.approvalId,
      decision: 'approve',
    })
    await wakeInbox(id)
  }

  it.each([
    { source: 'peer', policy: 'allow' },
    { source: 'peer', policy: 'ask' },
    { source: 'owner', policy: 'ask' },
  ] as const)(
    'preserves the $source request for a schedule with policy $policy after artifact approval',
    async ({ source, policy }) => {
      const id = await newAgentId()
      await updateSettings(id, {
        tools: ['create_artifact', 'schedule_task'],
        toolPolicy: { create_artifact: 'ask', schedule_task: policy },
      })
      const save = async () =>
        toolCallResponse({
          name: 'create_artifact',
          arguments: { filename: 'report.txt', content: 'Report' },
        })
      const schedule = async () =>
        toolCallResponse({
          name: 'schedule_task',
          arguments: {
            schedule: { kind: 'interval', every_seconds: 3600 },
            instruction: 'Refresh the report',
          },
        })
      vi.mocked(fetch).mockImplementationOnce(save)
      const message = { requestId: 'report', content: 'Save the report and refresh it hourly.' }
      if (source === 'peer') await env.AGENTS.getByName(uuidv7()).sendTo(id, message)
      else await exports.default.sendMessage(id, message)
      await waitForAnswer(id, message.requestId)

      vi.mocked(fetch).mockImplementationOnce(save).mockImplementationOnce(schedule)
      if (policy === 'ask') vi.mocked(fetch).mockImplementationOnce(schedule)
      vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Report scheduled'))
      await approvePending(id, 'create_artifact')
      if (policy === 'ask') {
        await expect.poll(async () => (await exports.default.deferredCalls(id)).length).toBe(2)
        expect((await rows(id)).tasks).toHaveLength(0)
        await approvePending(id, 'schedule_task')
      }
      await waitForAssistantText(id, 'Report scheduled')
      expect((await rows(id)).tasks).toMatchObject([
        { category: 'schedule', instruction: 'Refresh the report', schedule: { kind: 'interval' } },
      ])
      const calls = await exports.default.deferredCalls(id)
      expect(calls).toHaveLength(policy === 'ask' ? 2 : 1)
      expect(calls.every((call) => call.state === 'consumed')).toBe(true)
    },
  )

  it.each([MAX_FOLLOWUP_HOPS - 1, MAX_FOLLOWUP_HOPS])(
    'preserves the scheduled peer hop %i when approving a one-time timer',
    async (scheduledHop) => {
      const id = await newAgentId()
      await updateSettings(id, { tools: ['schedule_task'], toolPolicy: { schedule_task: 'ask' } })
      const schedule = async () =>
        toolCallResponse({
          name: 'schedule_task',
          arguments: { schedule: { kind: 'once', delay_seconds: 120 }, instruction: 'Check again' },
        })
      vi.mocked(fetch).mockImplementationOnce(schedule)
      await env.AGENTS.getByName(id).sendMessage(
        { requestId: 'scheduled-peer', content: 'Check again in two minutes.' },
        { senderAgentId: uuidv7(), hop: 1, scheduledHop },
      )
      await waitForAnswer(id, 'scheduled-peer')
      expect((await rows(id)).tasks).toHaveLength(0)
      let result = ''
      vi.mocked(fetch)
        .mockImplementationOnce(schedule)
        .mockImplementationOnce(async (_, init) => {
          result = requestBody(init)
          return textResponse('Timer attempted')
        })
      await approvePending(id, 'schedule_task')
      await waitForAssistantText(id, 'Timer attempted')
      const { tasks } = await rows(id)
      if (scheduledHop === MAX_FOLLOWUP_HOPS) {
        expect(result).toContain('schedule_followup_limit')
        expect(tasks).toHaveLength(0)
        expect(await exports.default.deferredCalls(id)).toMatchObject([{ state: 'approved' }])
      } else {
        expect(tasks).toMatchObject([
          { category: 'followup', followupHop: scheduledHop + 1, instruction: 'Check again' },
        ])
        expect(await exports.default.deferredCalls(id)).toMatchObject([{ state: 'consumed' }])
      }
    },
  )

  it.each([0, MAX_FOLLOWUP_HOPS])(
    'preserves scheduled authority and follow-up hop %i through two tracked contacts',
    async (followupHop) => {
      const sender = await newAgentId()
      const relay = await newAgentId()
      const receiver = await enabled()
      for (const id of [sender, relay]) {
        await updateSettings(id, {
          tools: ['contact_agent', 'schedule_task'],
          toolPolicy: { contact_agent: 'allow', schedule_task: 'allow' },
        })
      }
      const task = await due(sender)
      await runInDurableObject(env.AGENTS.getByName(sender), (_, state) => {
        updateScheduledTaskHop(state.storage.sql, { id: task.id, followupHop })
      })
      const forward = (target: string) =>
        toolCallResponse({
          name: 'contact_agent',
          arguments: { target, message: 'Arrange a check.' },
        })
      let recurring = ''
      let once = ''
      vi.mocked(fetch)
        .mockImplementationOnce(async () => forward(relay))
        .mockImplementationOnce(async () => forward(receiver))
        .mockImplementationOnce(async () =>
          toolCallResponse({
            name: 'schedule_task',
            arguments: {
              schedule: { kind: 'interval', every_seconds: 3600 },
              instruction: 'Recurring',
            },
          }),
        )
        .mockImplementationOnce(async (_input, init) => {
          recurring = requestBody(init)
          return toolCallResponse({
            name: 'schedule_task',
            arguments: { schedule: { kind: 'once', delay_seconds: 120 }, instruction: 'One check' },
          })
        })
        .mockImplementationOnce(async (_input, init) => {
          once = requestBody(init)
          return textResponse('Finished checking')
        })
      await wake(sender)
      await waitForScheduledRun(sender, task.id, task.rule.start)
      expect(recurring).toContain('schedule_owner_required')
      const { tasks } = await rows(receiver)
      if (followupHop === MAX_FOLLOWUP_HOPS) {
        expect(once).toContain('schedule_followup_limit')
        expect(tasks).toHaveLength(0)
      } else {
        expect(tasks).toMatchObject([
          { category: 'followup', instruction: 'One check', followupHop: followupHop + 1 },
        ])
      }
    },
  )
})

it.each(['kodama.agent-message', 'kodama.scheduled-message'])(
  'rejects owner input mixed with %s in the adopted run',
  async (kind) => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const adopted = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    vi.mocked(fetch)
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return textResponse('First')
      })
      .mockImplementationOnce(async () => {
        adopted.resolve()
        await finish.promise
        return textResponse('Mixed')
      })
    await withHarness({ steeringMode: 'all', followUpMode: 'all' }, async (harness, state) => {
      const root = await harness.root(BACKGROUND_CONTEXT)
      try {
        await root.submit({ type: 'input', content: 'First' }, BACKGROUND_CONTEXT)
        await started.promise
        const owner = await root.submit(
          { type: 'input', content: 'Owner', whenBusy: 'steer' },
          BACKGROUND_CONTEXT,
        )
        const external = await root.submit(
          {
            type: 'input',
            content: 'Not owner',
            whenBusy: 'followUp',
            entry: { kind, data: { hop: 0 } },
          },
          BACKGROUND_CONTEXT,
        )
        release.resolve()
        await adopted.promise
        const live = await harness.snapshot(LiveDoc, ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT)
        if (!live?.run) throw new Error('Missing adopted run')
        expect(live.run.inputs).toHaveLength(2)
        await expect(
          mutateSchedule(
            await openLocalDb(state.storage),
            harness,
            {
              operation: 'create',
              schedule: { kind: 'once', delay_seconds: 60 },
              instruction: 'Forbidden',
            },
            { taskId: live.run.taskId, conversationId: ROOT_CONVERSATION_ID },
            BACKGROUND_CONTEXT,
            () => {},
          ),
        ).rejects.toThrow('schedule_owner_required')
        finish.resolve()
        await owner.wait(BACKGROUND_CONTEXT)
        await external.wait(BACKGROUND_CONTEXT)
      } finally {
        release.resolve()
        finish.resolve()
      }
    })
  },
)

describe('scheduled dispatch and receipts', () => {
  it('routes legacy transcript reviews to instruction approvals in Japanese', async () => {
    const id = await enabled()
    const task = await due(
      id,
      false,
      'Run the transcript-healthcheck skill. Propose concrete improvements via send_outbox only if useful.',
    )
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    const body = requestBody(vi.mocked(fetch).mock.calls[0]?.[1])
    expect(body).not.toContain('Propose concrete improvements via send_outbox')
    expect(body).toContain('update_agent_config with target, expectedVersion, reason and choices')
    expect(body).toContain('in Japanese')
  })

  it.each(['credentials', 'registry'] as const)(
    'immediately refuses a never-admitted occurrence after %s access is removed',
    async (reason) => {
      const id = await enabled()
      const credential =
        reason === 'credentials'
          ? await exports.default.putCredential({
              requestId: uuidv7(),
              provider: 'anthropic',
              secret: 'sk-ant-scheduling-test',
            })
          : undefined
      if (credential)
        await updateSettings(id, { model: { provider: 'anthropic', modelId: 'claude-haiku-4-5' } })
      await due(id)
      if (credential) await exports.default.revokeCredential(credential.credentialId)
      else await updateAgentStatus(management, { agentId: id, status: 'archived' })
      await wake(id)
      expect((await rows(id)).tasks[0]).toMatchObject({
        state: 'failed',
        latest: {
          state: 'failed',
          admissionStarted: false,
          attempts: 0,
          outcome: 'admission_refused',
        },
      })
      expect(vi.mocked(fetch).mock.calls).toHaveLength(0)
    },
  )

  it('keeps a recurring schedule active when retries run out or the agent is paused', async () => {
    await withHarness({}, async (harness, state) => {
      const local = await openLocalDb(state.storage)
      const start = Date.now() - 1000
      insertReservation(
        local,
        {
          sourceTask: 'recurring-outage',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Every minute',
          rule: { kind: 'interval', start, every: 60_000 },
          nextDue: start,
        },
        start - 1,
      )
      const fail = (message: string) => async () => {
        throw new Error(message)
      }
      const admit = vi.fn(async () => {})
      const dispatch = (prepare: () => Promise<void>) =>
        dispatchSchedules(local, harness, state.storage, (operation) => operation(), prepare, admit)
      await dispatch(fail('credential_unavailable: credential is busy'))
      updateScheduledOccurrencesAttemptsRetry(local.sql, { attempts: 4, retryAt: Date.now() - 1 })
      await dispatch(fail('credential_unavailable: credential is busy'))
      const afterOutage = listReservations(local).tasks[0]
      expect(afterOutage).toMatchObject({
        state: 'active',
        latest: { outcome: 'admission_retry_exhausted' },
      })
      expect(afterOutage?.nextDue).not.toBeNull()

      const paused = insertReservation(
        local,
        {
          sourceTask: 'recurring-paused',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Every minute',
          rule: { kind: 'interval', start, every: 60_000 },
          nextDue: start,
        },
        start - 1,
      )
      await dispatch(fail('agent_restricted: external calls are stopped while the agent is paused'))
      expect(listReservations(local).tasks.find((task) => task.taskId === paused.id)).toMatchObject(
        {
          state: 'active',
          latest: { outcome: 'admission_refused' },
        },
      )
      expect(admit).not.toHaveBeenCalled()
    })
  })

  it.each([
    'credential_unavailable: credential is busy',
    'credential_unavailable: OAuth refresh temporarily unavailable',
    'credential_unavailable: OAuth refresh request failed',
  ])('keeps transient preparation failure retryable: %s', async (message) => {
    await withHarness({}, async (harness, state) => {
      const local = await openLocalDb(state.storage)
      const start = Date.now() - 1000
      insertReservation(
        local,
        {
          sourceTask: 'transient-prepare',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Retry later',
          rule: { kind: 'once', start },
          nextDue: start,
        },
        start - 1,
      )
      const admit = vi.fn(async () => {})
      await dispatchSchedules(
        local,
        harness,
        state.storage,
        (operation) => operation(),
        async () => {
          throw new Error(message)
        },
        admit,
      )
      expect(listReservations(local).tasks[0]).toMatchObject({
        state: 'active',
        latest: { state: 'dispatching', admissionStarted: false, attempts: 1, outcome: null },
      })
      expect(admit).not.toHaveBeenCalled()
      expect(listAllNotifications(local.sql)).toEqual([])
      updateScheduledOccurrencesAttemptsRetry(local.sql, {
        attempts: 4,
        retryAt: Date.now() - 1,
      })
      await dispatchSchedules(
        local,
        harness,
        state.storage,
        (operation) => operation(),
        async () => {
          throw new Error(message)
        },
        admit,
      )
      expect(listReservations(local).tasks[0]?.latest?.outcome).toBe('admission_retry_exhausted')
      expect(listAllNotifications(local.sql)).toMatchObject([{ outcome: 'failed' }])
    })
  })

  it('keeps a busy refusal before Pi admission unfenced and settles it when disabled', async () => {
    await withHarness({}, async (harness, state) => {
      const local = await openLocalDb(state.storage)
      const start = Date.now() - 1000
      insertReservation(
        local,
        {
          sourceTask: 'busy-before-admission',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Work',
          rule: { kind: 'once', start },
          nextDue: start,
          sessionMode: 'new',
        },
        start,
      )
      await dispatchSchedules(
        local,
        harness,
        state.storage,
        (op) => op(),
        async () => {},
        async () => {
          throw busyForNewSessionError()
        },
      )
      expect(listReservations(local).tasks[0]?.latest).toMatchObject({
        state: 'dispatching',
        admissionStarted: false,
      })
      updateScheduledOccurrencesAttemptsRetry(local.sql, { attempts: 0, retryAt: Date.now() - 1 })
      await dispatchSchedules(
        local,
        harness,
        state.storage,
        (op) => op(),
        async () => {
          throw new Error('schedule_disabled')
        },
        async () => {
          throw new Error('unexpected admission')
        },
      )
      expect(listReservations(local).tasks[0]?.latest?.outcome).toBe('admission_refused')
    })
  })
  it('refuses an occurrence whose agent the registry no longer has', async () => {
    await withHarness({}, async (harness, state) => {
      const local = await openLocalDb(state.storage)
      const start = Date.now() - 1000
      insertReservation(
        local,
        {
          sourceTask: 'unregistered-prepare',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Never runs',
          rule: { kind: 'once', start },
          nextDue: start,
        },
        start - 1,
      )
      await dispatchSchedules(
        local,
        harness,
        state.storage,
        (operation) => operation(),
        async () => {
          throw new Error('credential_unavailable: agent is not registered')
        },
        vi.fn(async () => {}),
      )
      expect(listReservations(local).tasks[0]?.latest?.outcome).toBe('admission_refused')
    })
  })

  it('keeps uncertain admission recoverable after a later permanent refusal', async () => {
    const id = await enabled()
    const task = await due(id)
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      claimOccurrence(local, task, task.rule.start, undefined, Date.now() - 1000)
      updateScheduledOccurrencesAdmissionAttempts(local.sql, {
        admissionStarted: true,
        attempts: 5,
      })
    })
    await updateSettings(id, { tools: [] })
    await wake(id)
    expect((await rows(id)).tasks[0]).toMatchObject({
      state: 'active',
      latest: { state: 'dispatching', admissionStarted: true, attempts: 6 },
    })
    expect(vi.mocked(fetch).mock.calls).toHaveLength(0)
    expect((await exports.default.notifications(id)).notifications).toEqual([])
  })
  it('survives eviction, finishes silently by default without granting URLs, and does not replay on another wake', async () => {
    const id = await enabled()
    const task = await due(id)
    await evictDurableObject(env.AGENTS.getByName(id))
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    await wake(id)
    const inbox = await exports.default.notifications(id)
    expect(inbox.notifications).toEqual([])
    expect(vi.mocked(fetch).mock.calls).toHaveLength(1)
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      expect(
        isKnownUrl(local, String(ROOT_CONVERSATION_ID), 'https://example.org/scheduled-only'),
      ).toBe(false)
      expect(listAllUsage(local.sql).map((row) => row.actorKind)).toEqual(['system'])
      expect(listAllScheduledOccurrences(local.sql)).toHaveLength(1)
    })
  })

  it('does not substitute an owner message for the next scheduled occurrence', async () => {
    const id = await enabled()
    const task = await due(id)
    const requestId = `scheduled-${task.id}-${task.rule.start}`
    await exports.default.sendMessage(id, { requestId, content: 'Owner message' })
    await waitForAnswer(id, requestId)
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(requestBody(vi.mocked(fetch).mock.calls[1]?.[1])).toContain(task.instruction)
  })

  it.each(['matching', 'unrelated'] as const)(
    'recovers a legacy occurrence with a %s Pi receipt',
    async (source) => {
      await withHarness(undefined, async (harness, state) => {
        const db = await openLocalDb(state.storage)
        const at = Date.now() - 60_000
        const task = insertReservation(
          db,
          {
            sourceTask: 'legacy',
            sourceEntry: 1,
            arguments: '{}',
            instruction: 'Run legacy work',
            rule: { kind: 'once', start: at },
            nextDue: at,
          },
          at,
        )
        const legacyId = `scheduled-${task.id}-${at}`
        const claim = claimOccurrence(db, task, at, undefined, at)
        rekeyOccurrence(db, claim.id, legacyId)
        markAdmissionStarted(db, legacyId)
        const root = await harness.root(BACKGROUND_CONTEXT)
        const prior = await root.submit(
          {
            type: 'input',
            requestId: legacyId,
            content: 'Prior input',
            ...(source === 'matching'
              ? {
                  entry: {
                    kind: 'kodama.scheduled-message',
                    data: { taskId: task.id, nominalAt: at, hop: 0 },
                  },
                }
              : {}),
          },
          BACKGROUND_CONTEXT,
        )
        await prior.wait(BACKGROUND_CONTEXT)
        const submitted: string[] = []
        await dispatchSchedules(
          db,
          harness,
          state.storage,
          (op) => op(),
          async () => {},
          async (draft) => {
            if (draft.requestId) submitted.push(draft.requestId)
            await (await root.submit(draft, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT)
          },
        )
        expect(submitted).toEqual(source === 'matching' ? [] : [`scheduled:${task.id}:${at}`])
        expect(listReservations(db).tasks[0]?.latest).toMatchObject({
          outcome: 'done',
          state: 'settled',
        })
      })
    },
  )

  it('coalesces missed intervals and does not overlap an unfinished execution', async () => {
    const id = await enabled()
    await due(id, true)
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    vi.mocked(fetch).mockImplementationOnce(async () => {
      started.resolve()
      return response.promise
    })
    try {
      await wake(id)
      await started.promise
      await wake(id)
      const task = (await rows(id)).tasks[0]
      expect(task?.latest?.state).toBe('submitted')
      expect(task?.latest?.coalescedFrom).toBeLessThan(task?.latest?.nominalAt ?? 0)
      expect(vi.mocked(fetch).mock.calls).toHaveLength(1)
    } finally {
      response.resolve(textResponse('Finished'))
    }
    await expect.poll(async () => (await rows(id)).tasks[0]?.latest?.outcome).toBe('done')
    expect((await rows(id)).tasks[0]?.state).toBe('active')
  })

  it('recovers acceptance before applying a newly disabled tool policy', async () => {
    const id = await enabled()
    const task = await due(id)
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      updateResetScheduledOccurrencesDispatching(local.sql, { retryAt: Date.now() - 1000 })
      updateAllScheduledTasksState(local.sql, { state: 'active' })
    })
    await updateSettings(id, { tools: [] })
    await wake(id)
    expect((await rows(id)).tasks[0]?.latest?.outcome).toBe('done')
    expect(vi.mocked(fetch).mock.calls).toHaveLength(1)
  })

  it('refuses future admission when disabled and does not create recursive reservations', async () => {
    const disabled = await enabled()
    await due(disabled)
    await updateSettings(disabled, { tools: [] })
    await wake(disabled)
    expect((await rows(disabled)).tasks[0]).toMatchObject({
      state: 'failed',
      latest: { outcome: 'admission_refused' },
    })
    expect((await exports.default.notifications(disabled)).notifications).toMatchObject([
      { outcome: 'failed', summary: 'Scheduled execution failed.' },
    ])
    const id = await enabled()
    const task = await due(id)
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'schedule_task',
          arguments: {
            schedule: { kind: 'interval', every_seconds: 60 },
            instruction: 'Recursive',
          },
        }),
      )
      .mockImplementationOnce(async (_input, init) => {
        expect(requestBody(init)).toContain('schedule_owner_required')
        return textResponse('Refused')
      })
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    expect((await rows(id)).tasks).toHaveLength(1)
  })

  it('retries a claimed but never submitted occurrence after eviction using its original ID', async () => {
    const id = await enabled()
    const task = await due(id)
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      claimOccurrence(local, task, task.rule.start, undefined, Date.now() - 1000)
    })
    await evictDurableObject(env.AGENTS.getByName(id))
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      expect(listScheduledOccurrencesByTask(local.sql, { taskId: task.id })).toHaveLength(1)
    })
  })

  it('supports pausing, resuming, and editing schedules and session_mode via update_scheduled_task', async () => {
    expect(
      createScheduleTools().find((tool) => tool.name === 'update_scheduled_task')?.replay,
    ).toBe('unsafe')

    const id = await enabled()
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'schedule_task',
        arguments: {
          schedule: { kind: 'interval', every_seconds: 3600 },
          instruction: 'Initial check',
        },
      }),
    )
    await exports.default.sendMessage(id, { requestId: 'create-upd', content: 'Schedule check.' })
    await waitForAnswer(id, 'create-upd')
    const created = (await rows(id)).tasks[0]
    if (!created) throw new Error('Missing task')
    expect(created.sessionMode).toBe('new')

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'update_scheduled_task',
        arguments: { task_id: created.taskId, action: 'pause' },
      }),
    )
    await exports.default.sendMessage(id, { requestId: 'pause-upd', content: 'Pause it.' })
    await waitForAnswer(id, 'pause-upd')
    expect((await rows(id)).tasks[0]?.state).toBe('paused')

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'update_scheduled_task',
        arguments: {
          task_id: created.taskId,
          action: 'resume',
          instruction: 'Updated check',
        },
      }),
    )
    await exports.default.sendMessage(id, { requestId: 'resume-upd', content: 'Resume and edit.' })
    await waitForAnswer(id, 'resume-upd')
    expect((await rows(id)).tasks[0]).toMatchObject({
      state: 'active',
      instruction: 'Updated check',
    })

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'update_scheduled_task',
        arguments: { task_id: created.taskId, session_mode: 'resume' },
      }),
    )
    await exports.default.sendMessage(id, {
      requestId: 'mode-upd',
      content: 'Switch session mode to resume.',
    })
    await waitForAnswer(id, 'mode-upd')
    expect((await rows(id)).tasks[0]?.sessionMode).toBe('resume')
  })

  it('allows autonomous one-time follow-ups up to the hop limit and sends alerts only via send_outbox', async () => {
    const id = await enabled()
    const task = await due(id)
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'schedule_task',
          arguments: {
            schedule: { kind: 'once', delay_seconds: 120 },
            instruction: 'Poll build status again',
          },
        }),
      )
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'send_outbox',
          arguments: {
            summary: 'Deploy alert',
            details: 'Build #42 failed smoke test',
          },
        }),
      )
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    const all = (await rows(id)).tasks
    const followup = all.find((t) => t.taskId !== task.id)
    expect(followup).toMatchObject({
      category: 'followup',
      followupHop: 1,
      sessionMode: 'resume',
      state: 'active',
    })
    const inbox = await exports.default.notifications(id)
    expect(inbox.notifications).toMatchObject([
      {
        source: 'outbox',
        outcome: 'succeeded',
        summary: 'Deploy alert',
        details: 'Build #42 failed smoke test',
      },
    ])

    if (!followup) throw new Error('Missing follow-up task')
    vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Owner response'))
    await exports.default.sendMessage(id, {
      requestId: 'between-runs',
      content: 'Owner-only message',
    })
    await waitForAnswer(id, 'between-runs')
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const past = Date.now() - 1000
      updateScheduledTaskHopAndRule(local.sql, {
        id: followup.taskId,
        followupHop: 5,
        rule: JSON.stringify({ kind: 'once', start: past }),
        nextDue: past,
      })
    })
    let observedCreateReject = ''
    let observedUpdateReject = ''
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'update_scheduled_task',
          arguments: {
            task_id: followup.taskId,
            instruction: 'Updated instruction at hop 5',
          },
        }),
      )
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'schedule_task',
          arguments: {
            schedule: { kind: 'once', delay_seconds: 120 },
            instruction: 'Hop 6',
          },
        }),
      )
      .mockImplementationOnce(async (_input, init) => {
        observedCreateReject = requestBody(init)
        return toolCallResponse({
          name: 'update_scheduled_task',
          arguments: {
            task_id: followup.taskId,
            schedule: { kind: 'once', delay_seconds: 120 },
          },
        })
      })
      .mockImplementationOnce(async (_input, init) => {
        observedUpdateReject = requestBody(init)
        return textResponse('Limit reached')
      })
    await wake(id)
    await expect
      .poll(
        async () =>
          (await rows(id)).tasks.find((t) => t.taskId === followup.taskId)?.latest?.outcome,
      )
      .toBe('done')
    expect(observedCreateReject).toContain(task.instruction)
    expect(observedCreateReject).not.toContain('Owner-only message')
    expect(observedCreateReject).toContain('schedule_followup_limit')
    expect(observedUpdateReject).toContain('schedule_followup_limit')
    const afterHop5 = (await rows(id)).tasks
    expect(afterHop5).toHaveLength(2)
    expect(afterHop5.find((t) => t.taskId === followup.taskId)).toMatchObject({
      instruction: 'Updated instruction at hop 5',
      followupHop: 5,
    })
  })

  it('allows a scheduled run to cancel follow-ups but not update or cancel ordinary schedules', async () => {
    const id = await enabled()
    const ordinary = await due(id)
    const followup = await runInDurableObject(
      env.AGENTS.getByName(id),
      async (_instance, state) => {
        const start = Date.now() + 120_000
        return insertReservation(
          await openLocalDb(state.storage),
          {
            sourceTask: 'cancel-followup',
            sourceEntry: 1,
            arguments: '{}',
            instruction: 'Original',
            rule: { kind: 'once', start },
            nextDue: start,
            category: 'followup',
            followupHop: 1,
          },
          Date.now(),
        )
      },
    )
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'update_scheduled_task',
          arguments: { task_id: ordinary.id, instruction: 'Denied' },
        }),
      )
      .mockImplementationOnce(async (_input, init) => {
        expect(requestBody(init)).toContain('schedule_owner_required')
        return toolCallResponse({
          name: 'cancel_scheduled_task',
          arguments: { task_id: ordinary.id },
        })
      })
      .mockImplementationOnce(async () =>
        toolCallResponse({ name: 'cancel_scheduled_task', arguments: { task_id: followup.id } }),
      )
    await wake(id)
    await waitForScheduledRun(id, ordinary.id, ordinary.rule.start)
    const page = await rows(id)
    expect(page.tasks.find((task) => task.taskId === ordinary.id)).toMatchObject({
      state: 'completed',
      instruction: ordinary.instruction,
    })
    expect(page.tasks.find((task) => task.taskId === followup.id)?.state).toBe('cancelled')
  })

  it('protects a follow-up promoted by the owner to a recurring reservation', async () => {
    const id = await enabled()
    const followup = await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const start = Date.now() + 3_600_000
      return insertReservation(
        await openLocalDb(state.storage),
        {
          sourceTask: 'promote',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Original',
          category: 'followup',
          followupHop: 1,
          rule: { kind: 'once', start },
          nextDue: start,
        },
        Date.now(),
      )
    })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'update_scheduled_task',
        arguments: { task_id: followup.id, schedule: { kind: 'interval', every_seconds: 3600 } },
      }),
    )
    await exports.default.sendMessage(id, { requestId: 'promote', content: 'Make it hourly' })
    await waitForAnswer(id, 'promote')
    const task = await due(id)
    vi.mocked(fetch)
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'update_scheduled_task',
          arguments: { task_id: followup.id, action: 'pause' },
        }),
      )
      .mockImplementationOnce(async () =>
        toolCallResponse({
          name: 'cancel_scheduled_task',
          arguments: { task_id: followup.id },
        }),
      )
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    expect((await rows(id)).tasks.find((row) => row.taskId === followup.id)).toMatchObject({
      category: 'schedule',
      schedule: { kind: 'interval' },
      state: 'active',
    })
  })

  it('advances followupHop when an autonomous run reschedules a follow-up', async () => {
    const id = await enabled()
    const task = await due(id)
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'schedule_task',
        arguments: {
          schedule: { kind: 'once', delay_seconds: 120 },
          instruction: 'Follow-up timer',
        },
      }),
    )
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    const followup = (await rows(id)).tasks.find((t) => t.taskId !== task.id)
    if (!followup) throw new Error('Missing follow-up task')

    const secondTask = await due(id)
    await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      updateScheduledTaskHop(local.sql, {
        id: secondTask.id,
        followupHop: 2,
      })
    })
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'update_scheduled_task',
        arguments: {
          task_id: followup.taskId,
          schedule: { kind: 'once', delay_seconds: 300 },
        },
      }),
    )
    await wake(id)
    await waitForScheduledRun(id, secondTask.id, secondTask.rule.start)
    expect((await rows(id)).tasks.find((t) => t.taskId === followup.taskId)?.followupHop).toBe(3)
  })

  it('isolates a fresh scheduled turn without replacing the owner transcript or context', async () => {
    const id = await enabled()
    vi.mocked(fetch).mockImplementationOnce(async () => textResponse('Remembered prior-secret-99.'))
    await exports.default.sendMessage(id, {
      requestId: 'prior-msg',
      content: 'User fact prior-secret-99.',
    })
    await waitForAnswer(id, 'prior-msg')

    const task = await due(id)
    let observedBody = ''
    vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
      observedBody = requestBody(init)
      return textResponse('Fresh scheduled check complete.')
    })

    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    expect(observedBody).toContain('Read https://example.org/scheduled-only')
    expect(observedBody).not.toContain('prior-secret-99')
    using snapshot = await exports.default.snapshot(id)
    expect(snapshot.snapshot.messages.map((message) => message.text)).toContain(
      'User fact prior-secret-99.',
    )

    let resumedBody = ''
    vi.mocked(fetch).mockImplementationOnce(async (_input, init) => {
      resumedBody = requestBody(init)
      return textResponse('Continuing our conversation.')
    })
    await exports.default.sendMessage(id, { requestId: 'resume-owner', content: 'Continue.' })
    await waitForAnswer(id, 'resume-owner')
    expect(resumedBody).toContain('prior-secret-99')
    expect(resumedBody).not.toContain('Fresh scheduled check complete.')
    expect(resumedBody).not.toContain('https://example.org/scheduled-only')
    await runInDurableObject(env.AGENTS.getByName(id), async (instance) => {
      const page = await instance.readEntries({ after: 0, limit: 50 })
      expect(page.entries.map((e) => e.text).join('\n')).toContain('prior-secret-99')
      expect(
        page.entries.filter((entry) =>
          entry.text.includes('Read https://example.org/scheduled-only'),
        ),
      ).toEqual([expect.objectContaining({ role: 'scheduled' })])
    })
  })

  it('defers an isolated follow-up rather than settling it together with an owner steer', async () => {
    const id = await enabled()
    const task = await due(id)
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'schedule_task',
        arguments: {
          schedule: { kind: 'once', delay_seconds: 120 },
          instruction: 'Background continuation',
        },
      }),
    )
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    const followup = (await rows(id)).tasks.find((t) => t.category === 'followup')
    if (!followup) throw new Error('Missing follow-up')
    const baseline = vi.mocked(fetch).mock.calls.length
    const started = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<Response>()
    vi.mocked(fetch).mockImplementationOnce(async () => {
      started.resolve()
      return gate.promise
    })
    await exports.default.sendMessage(id, { requestId: 'active', content: 'Owner request' })
    await started.promise
    const start = Date.now() - 1000
    try {
      await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
        const local = await openLocalDb(state.storage)
        updateScheduledTaskHopAndRule(local.sql, {
          id: followup.taskId,
          followupHop: 1,
          rule: JSON.stringify({ kind: 'once', start }),
          nextDue: start,
        })
      })
      await wake(id)
      await exports.default.sendMessage(id, {
        requestId: 'steer',
        whenBusy: 'steer',
        content: 'Owner steer',
      })
      expect((await rows(id)).tasks.find((t) => t.taskId === followup.taskId)?.latest?.state).toBe(
        'dispatching',
      )
    } finally {
      gate.resolve(textResponse('Owner response'))
    }
    await waitForAnswer(id, 'steer')
    await runInDurableObject(env.AGENTS.getByName(id), (_, state) => {
      updateScheduledOccurrencesRetryAt(state.storage.sql, { retryAt: Date.now() - 1 })
    })
    await wake(id)
    await waitForScheduledRun(id, followup.taskId, start)
    const bodies = vi
      .mocked(fetch)
      .mock.calls.slice(baseline)
      .map(([, init]) => requestBody(init))
    const background = bodies.filter((body) => body.includes('Background continuation'))
    expect(background).toHaveLength(1)
    expect(background[0]).toContain(task.instruction)
    expect(background[0]).not.toContain('Owner steer')
    expect(bodies.some((body) => body.includes('Owner steer'))).toBe(true)
  })

  it('does not compact the owner transcript when a fresh run hits the shared threshold', async () => {
    const id = await enabled()
    const bodies = mockModel({ usage: COMPACT_AFTER_TURN_7 })
    for (let turn = 0; turn <= 7; turn++) await say(id, `t${turn}`, `Owner turn ${turn}.${FILLER}`)
    const head = await headOf(id)
    const task = await due(id)
    await wake(id)
    await waitForScheduledRun(id, task.id, task.rule.start)
    expect(await headOf(id)).toBe(head)
    expect(bodies.at(-1)).toContain(task.instruction)
    expect(bodies.at(-1)).not.toContain('Owner turn')
  })

  it('defers session_mode new scheduled dispatch while a turn is active and runs isolated after it finishes', async () => {
    const id = await enabled()
    const started = Promise.withResolvers<void>()
    const finishSlow = Promise.withResolvers<Response>()
    let observedScheduledBody = ''

    vi.mocked(fetch)
      .mockImplementationOnce(async () => {
        started.resolve()
        return finishSlow.promise
      })
      .mockImplementationOnce(async (_input, init) => {
        observedScheduledBody = requestBody(init)
        return textResponse('Isolated scheduled run complete.')
      })

    try {
      await exports.default.sendMessage(id, {
        requestId: 'active-operator-turn',
        content: 'Active secret active-secret-77.',
      })
      await started.promise

      const task = await due(id)
      await wake(id)

      expect((await rows(id)).tasks[0]?.latest).toMatchObject({
        state: 'dispatching',
        attempts: 0,
      })
      expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1)

      finishSlow.resolve(textResponse('Operator turn finished.'))
      await waitForAnswer(id, 'active-operator-turn')

      await runInDurableObject(env.AGENTS.getByName(id), async (_instance, state) => {
        const local = await openLocalDb(state.storage)
        updateScheduledOccurrencesRetryAt(local.sql, {
          retryAt: Date.now() - 1,
        })
      })
      await wake(id)
      await waitForScheduledRun(id, task.id, task.rule.start)

      expect(observedScheduledBody).toContain('Read https://example.org/scheduled-only')
      expect(observedScheduledBody).not.toContain('active-secret-77')
    } finally {
      finishSlow.resolve(textResponse('Cleanup'))
    }
  })
})

describe('scheduledTasks', () => {
  it('reads the latest receipt for each task with a bounded number of SQL queries', async () => {
    const id = await newAgentId()
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const db = await openLocalDb(state.storage)
      const start = Date.now() - 120_000
      const create = (sourceTask: string) =>
        insertReservation(
          db,
          {
            sourceTask,
            sourceEntry: 1,
            arguments: '{}',
            instruction: sourceTask,
            rule: { kind: 'interval', start, every: 60_000 },
            nextDue: start,
          },
          start,
        )
      const repeated = create('repeated')
      const single = create('single')
      const waiting = create('waiting')
      for (let i = 3; i < 100; i++) create(`other-${i}`)
      const first = claimOccurrence(db, repeated, start, start + 60_000, start)
      settleOccurrence(db, first, 'done', start)
      const current = getReservation(db, repeated.id)
      if (!current) throw new Error('Missing repeated task')
      const latest = claimOccurrence(db, current, start + 60_000, start + 120_000, start + 60_000)
      const other = claimOccurrence(db, single, start, start + 60_000, start)
      using exec = vi.spyOn(db.sql, 'exec')
      const page = listReservations(db, 'open')
      expect(page.tasks).toHaveLength(100)
      expect(page.tasks.find((task) => task.taskId === repeated.id)?.latest).toEqual(latest)
      expect(page.tasks.find((task) => task.taskId === single.id)?.latest).toEqual(other)
      expect(page.tasks.find((task) => task.taskId === waiting.id)?.latest).toBeUndefined()
      expect(exec.mock.calls.length).toBeLessThanOrEqual(2)
    })
  })

  it('lists reservations with their rule and next time, filtered by state', async () => {
    const id = await enabled()
    const task = await due(id, true)
    const page = await exports.default.scheduledTasks(id)
    expect(page).toEqual({
      tasks: [
        {
          taskId: task.id,
          rule: task.rule,
          instruction: 'Read https://example.org/scheduled-only',
          category: 'schedule',
          sessionMode: 'new',
          state: 'active',
          executions: 0,
          maxExecutions: 100,
          nextDue: task.nextDue,
        },
      ],
    })
    expect(await exports.default.scheduledTasks(id, { state: 'open' })).toEqual(page)
    expect((await exports.default.scheduledTasks(id, { state: 'paused' })).tasks).toEqual([])
  })

  it('rejects an invalid cursor before reaching the agent', async () => {
    const id = await enabled()
    for (const cursor of ['', 'x'.repeat(101)])
      await expect(Promise.resolve(exports.default.scheduledTasks(id, { cursor }))).rejects.toThrow(
        TypeError,
      )
  })
})
