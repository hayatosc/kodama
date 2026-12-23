import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { EXTENSION_RETENTION_MS } from '../../contracts.ts'
import {
  listNotifications,
  readNotification,
  retainNotifications,
} from '../notifications.service.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  listAllNotifications,
  listAllScheduledOccurrences,
} from '../../testing/test-db.repository.ts'
import { openLocalDb } from './local.ts'
import {
  cancelReservation,
  claimOccurrence,
  dueReservations,
  insertReservation,
  listReservations,
  MAX_ACTIVE_FOLLOWUPS,
  nextScheduleWake,
  pendingOccurrences,
  recordAccepted,
  reservationReplay,
  retainScheduledReceipts,
  settleOccurrence,
  updateReservation,
} from './scheduled-tasks.repository.ts'
import type { LocalDb } from './local.ts'

function insert(local: LocalDb, sourceTask = crypto.randomUUID(), every = 60_000) {
  return insertReservation(
    local,
    {
      sourceTask,
      sourceEntry: 1,
      arguments: '{}',
      instruction: 'Work',
      rule: { kind: 'interval', start: 1000, every },
      nextDue: 1000,
    },
    1,
  )
}

describe('reservation store', () => {
  it.each([
    [60_000, 100],
    [86_400_000, 365],
  ])('runs a reservation every %i ms exactly %i times', async (every, limit) => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const { id } = insert(local, 'tool-1', every)
      let runs = 0
      for (let task = dueReservations(local, Infinity)[0]; task;) {
        const at = task.nextDue ?? 0
        settleOccurrence(local, claimOccurrence(local, task, at, at + every, at), 'done', at)
        runs++
        if (runs === limit - 1) expect(listAllNotifications(local.sql)).toEqual([])
        task = dueReservations(local, Infinity)[0]
      }
      expect(runs).toBe(limit)
      expect(listReservations(local).tasks).toMatchObject([
        { taskId: id, state: 'completed', executions: limit, maxExecutions: limit },
      ])
      expect(listAllNotifications(local.sql)).toMatchObject([
        { summary: 'Schedule reached its execution limit.' },
      ])
    })
  })

  it('applies the lower limit when a well-used daily reservation becomes frequent', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const { id } = insert(local, 'tool-1', 86_400_000)
      for (let run = 0; run < 100; run++) {
        const [task] = dueReservations(local, Infinity)
        if (!task?.nextDue) throw new Error('Missing next occurrence')
        const at = task.nextDue
        const claim = claimOccurrence(local, task, at, at + 86_400_000, at)
        settleOccurrence(local, claim, 'done', at)
      }
      expect(() =>
        updateReservation(local, id, { rule: { kind: 'interval', start: 1000, every: 60_000 } }),
      ).toThrow('schedule_execution_limit')
      expect(updateReservation(local, id, { instruction: 'Still daily' }).status).toBe('updated')
    })
  })
  it('preserves a replay identity and rejects changed arguments', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const task = insert(local, 'tool-1')
      expect(reservationReplay(local, 'tool-1', '{}')?.id).toBe(task.id)
      expect(() => reservationReplay(local, 'tool-1', '{"changed":true}')).toThrow(
        'schedule_replay_mismatch',
      )
    })
  })

  it('arms the earliest due task even when an active task has no due time', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      state.storage.sql.exec(
        `INSERT INTO kodama_scheduled_tasks
           (id, source_task, source_entry, arguments, instruction, rule, state, next_due, created_at)
         VALUES ('undated', 'undated', 1, '{}', 'x', '{}', 'active', NULL, 0)`,
      )
      insert(local)
      expect(nextScheduleWake(local)).toBe(1000)
    })
  })

  it('claims atomically, blocks overlap, settles done silently, and cancellation cannot resurrect a definition', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const task = insert(local)
      const occurrence = claimOccurrence(local, task, 121_000, 181_000, 122_000)
      expect(occurrence).toMatchObject({
        id: `scheduled:${task.id}:121000`,
        coalescedFrom: 1000,
        state: 'dispatching',
      })
      expect(dueReservations(local, 200_000)).toEqual([])
      expect(nextScheduleWake(local)).toBe(122_000)
      expect(() => claimOccurrence(local, task, 121_000, 181_000, 122_000)).toThrow(
        'schedule_claim_changed',
      )
      expect(cancelReservation(local, task.id)).toMatchObject({
        status: 'cancelled',
        tooLateForCurrent: true,
      })
      recordAccepted(local, occurrence.id, 42, 123_000)
      expect(nextScheduleWake(local)).toBe(183_000)
      settleOccurrence(local, occurrence, 'done', 124_000)
      expect(listReservations(local).tasks[0]).toMatchObject({
        state: 'cancelled',
        nextDue: null,
        latest: { state: 'settled', outcome: 'done' },
      })
      expect(nextScheduleWake(local)).toBeUndefined()
      expect(listNotifications(local, {}, 124_001).notifications).toEqual([])
    })
  })

  it.each([false, true])(
    'settles paused definitions only when exhausted (failed=%s)',
    async (failed) => {
      await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
        const local = await openLocalDb(state.storage)
        const final = insertReservation(
          local,
          {
            sourceTask: 'one-shot',
            sourceEntry: 1,
            arguments: '{}',
            instruction: 'Work once',
            rule: { kind: 'once', start: 1000 },
            nextDue: 1000,
          },
          1,
        )
        const recurring = insert(local)
        for (const task of [final, recurring]) {
          const next = task === final ? undefined : 61_000
          const occurrence = claimOccurrence(local, task, 1000, next, 1000)
          updateReservation(local, task.id, { action: 'pause' })
          settleOccurrence(local, occurrence, failed ? 'admission_refused' : 'done', 2000, failed)
        }
        expect(reservationReplay(local, final.sourceTask, '{}')).toMatchObject({
          state: failed ? 'failed' : 'completed',
          nextDue: null,
        })
        expect(listReservations(local, 'open').tasks).toMatchObject([
          { taskId: recurring.id, state: 'paused', nextDue: 61_000 },
        ])
      })
    },
  )

  it('retains cursor and replay tombstone when old occurrence receipts expire', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const task = insert(local, 'tool-retained')
      const occurrence = claimOccurrence(local, task, 1000, 61_000, 1000)
      retainScheduledReceipts(local, 40 * 86_400_000)
      expect(pendingOccurrences(local)).toHaveLength(1)
      settleOccurrence(local, occurrence, 'done', 2000)
      retainScheduledReceipts(local, 40 * 86_400_000)
      expect(listReservations(local).tasks[0]?.latest).toBeUndefined()
      expect(reservationReplay(local, 'tool-retained', '{}')).toMatchObject({
        cursor: 1000,
        nextDue: 61_000,
      })
      retainNotifications(local, 40 * 86_400_000)
      settleOccurrence(local, occurrence, 'done', 40 * 86_400_000)
      recordAccepted(local, occurrence.id, 42, 40 * 86_400_000)
      expect(listAllNotifications(local.sql)).toEqual([])
      expect(listAllScheduledOccurrences(local.sql)).toEqual([])
    })
  })

  it('commits failure state and notification atomically, with first transition winning after expiry', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const task = insert(local)
      const occurrence = claimOccurrence(local, task, 1000, 61_000, 1000)
      expect(() => settleOccurrence(local, occurrence, 'unanswered:faulted', -1)).toThrow(
        'Invalid notification timestamp',
      )
      expect(pendingOccurrences(local)).toHaveLength(1)
      expect(listAllNotifications(local.sql)).toEqual([])
      settleOccurrence(local, occurrence, 'unanswered:faulted', 2000)
      readNotification(local, 1, 3000)
      settleOccurrence(local, occurrence, 'unanswered:aborted', 4000)
      recordAccepted(local, occurrence.id, 42, 5000)
      expect(listAllNotifications(local.sql)).toMatchObject([
        { sourceId: occurrence.id, outcome: 'failed', readAt: 3000, createdAt: 2000 },
      ])
      expect(pendingOccurrences(local)).toEqual([])
      retainNotifications(local, 2000 + EXTENSION_RETENTION_MS)
      settleOccurrence(local, occurrence, 'unanswered:faulted', 2001 + EXTENSION_RETENTION_MS)
      expect(listAllNotifications(local.sql)).toEqual([])
      expect(listReservations(local).tasks[0]?.latest?.outcome).toBe('unanswered:faulted')
      const next = reservationReplay(local, task.sourceTask, '{}')
      if (!next) throw new Error('Missing reservation')
      const second = claimOccurrence(local, next, 61_000, 121_000, 2001 + EXTENSION_RETENTION_MS)
      settleOccurrence(local, second, 'unanswered:model_error', 2002 + EXTENSION_RETENTION_MS)
      expect(listAllNotifications(local.sql)).toMatchObject([{ seq: 2, sourceId: second.id }])
    })
  })

  it.each([
    ['unanswered:aborted', false, 'cancelled'],
    ['unanswered:model_error', false, 'failed'],
    ['unanswered:faulted', false, 'failed'],
    ['unanswered:stale', false, 'unanswered'],
    ['admission_refused', true, 'failed'],
    ['admission_retry_exhausted', true, 'failed'],
  ] as const)(
    'notifies %s without stopping accepted recurring executions',
    async (outcome, failed, expected) => {
      await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
        const local = await openLocalDb(state.storage)
        const task = insert(local)
        const occurrence = claimOccurrence(local, task, 1000, 61_000, 1000)
        settleOccurrence(local, occurrence, outcome, 2000, failed)
        expect(listNotifications(local, {}, 2001).notifications[0]).toMatchObject({
          outcome: expected,
          sourceId: occurrence.id,
          details: 'Work',
        })
        expect(listReservations(local).tasks[0]?.state).toBe(failed ? 'failed' : 'active')
      })
    },
  )

  it('supports pause, resume, edit, and caps active follow-up timers separately', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const task = insert(local)
      expect(updateReservation(local, task.id, { action: 'pause' })).toMatchObject({
        status: 'updated',
        task: { state: 'paused' },
      })
      expect(dueReservations(local, 10_000)).toEqual([])
      expect(
        updateReservation(local, task.id, {
          action: 'resume',
          instruction: 'Updated work',
          nextDue: 2000,
        }),
      ).toMatchObject({
        status: 'updated',
        task: { state: 'active', instruction: 'Updated work', nextDue: 2000 },
      })
      const createdFollowups: string[] = []
      for (let i = 0; i < MAX_ACTIVE_FOLLOWUPS; i++) {
        createdFollowups.push(
          insertReservation(
            local,
            {
              sourceTask: `followup-${i}`,
              sourceEntry: 1,
              arguments: '{}',
              instruction: 'Follow up',
              rule: { kind: 'once', start: 5000 },
              nextDue: 5000,
              category: 'followup',
              followupHop: 1,
            },
            1000,
          ).id,
        )
      }
      expect(() =>
        insertReservation(
          local,
          {
            sourceTask: 'followup-overflow',
            sourceEntry: 1,
            arguments: '{}',
            instruction: 'Follow up',
            rule: { kind: 'once', start: 5000 },
            nextDue: 5000,
            category: 'followup',
            followupHop: 1,
          },
          1000,
        ),
      ).toThrow('schedule_followup_quota')

      const pausedId = createdFollowups[0]
      if (!pausedId) throw new Error('Missing follow-up')
      expect(updateReservation(local, pausedId, { action: 'pause' })).toMatchObject({
        status: 'updated',
        task: { state: 'paused' },
      })
      insertReservation(
        local,
        {
          sourceTask: 'followup-replacement',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'Follow up',
          rule: { kind: 'once', start: 5000 },
          nextDue: 5000,
          category: 'followup',
          followupHop: 1,
        },
        1000,
      )
      expect(() => updateReservation(local, pausedId, { action: 'resume', nextDue: 6000 })).toThrow(
        'schedule_followup_quota',
      )
    })
  })

  it('counts stopped-but-unsettled reservations, enforces quota, and paginates by stable ID', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const first = insert(local)
      const occurrence = claimOccurrence(local, first, 1000, 61_000, 1000)
      cancelReservation(local, first.id)
      for (let i = 1; i < 100; i++) insert(local)
      expect(() => insert(local)).toThrow('schedule_quota')
      const page = listReservations(local)
      const second = listReservations(local, undefined, page.nextCursor)
      expect(page.tasks).toHaveLength(50)
      expect(second.tasks).toHaveLength(50)
      expect(second.nextCursor).toBeUndefined()
      expect(new Set([...page.tasks, ...second.tasks].map((task) => task.taskId)).size).toBe(100)
      settleOccurrence(local, occurrence, 'done', 2000)
      const paused = insert(local)
      updateReservation(local, paused.id, { action: 'pause' })
      const open = listReservations(local, 'open')
      expect(open.nextCursor).toBeUndefined()
      expect(open.tasks).toHaveLength(100)
      expect(open.tasks.filter((row) => row.state === 'paused').map((row) => row.taskId)).toEqual([
        paused.id,
      ])
      expect(open.tasks.some((row) => row.taskId === first.id)).toBe(false)
    })
  })
})
