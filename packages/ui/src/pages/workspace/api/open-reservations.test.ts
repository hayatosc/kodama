/** Profile read boundaries and failure propagation. @module */
import { expect, test, vi } from 'vite-plus/test'
import { openReservations } from './open-reservations.js'
import type { ScheduledTaskQuery, ScheduledTaskView } from '@kodama/agents/protocol'

function active(taskId: string, nextDue: number): ScheduledTaskView {
  return {
    taskId,
    rule: { kind: 'once', start: nextDue },
    instruction: '',
    category: 'schedule',
    sessionMode: 'resume',
    state: 'active',
    nextDue,
  }
}

test('reads open states independently of settled history and includes the earliest run on page two', async () => {
  const first = Array.from({ length: 50 }, (_, i) => active(`task-${i}`, 100 + i))
  const scheduledTasks = vi.fn(async (_: string, query?: ScheduledTaskQuery) => {
    if (query?.state === 'paused') return { tasks: [] }
    if (query?.state === 'active')
      return query.cursor ? { tasks: [active('last', 5)] } : { tasks: first, nextCursor: 'next' }
    throw new Error('unfiltered history')
  })
  const tasks = await openReservations({ scheduledTasks }, 'id')
  expect(tasks).toHaveLength(51)
  expect(tasks.at(-1)?.nextDue).toBe(5)
  expect(scheduledTasks).toHaveBeenCalledTimes(3)
})

test('does not turn a failed read into an empty schedule', async () => {
  await expect(
    openReservations(
      {
        scheduledTasks: async () => {
          throw new Error('unavailable')
        },
      },
      'id',
    ),
  ).rejects.toThrow('unavailable')
})
