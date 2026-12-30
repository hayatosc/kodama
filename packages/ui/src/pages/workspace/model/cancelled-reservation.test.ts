import { expect, it } from 'vite-plus/test'
import { cancelledReservations } from './cancelled-reservation.js'
import type { ScheduledTaskView } from '@kodama/agents/protocol'

const now = Date.UTC(2026, 11, 30)
const step = (key: string) => ({
  kind: 'tool' as const,
  key,
  entryId: 1,
  timestamp: 1,
  toolCallId: key,
  name: 'cancel_scheduled_task',
  args: { task_id: 'morning' },
})
const daily = {
  kind: 'cron' as const,
  start: now - 1000,
  expression: '0 8 * * *',
  timezone: 'Asia/Tokyo',
}
const done = (cancelled: unknown) => ({
  state: 'done' as const,
  result: JSON.stringify({ status: 'cancelled', cancelled }),
  durationMs: 1,
})
const open: ScheduledTaskView = {
  taskId: 'morning',
  rule: daily,
  instruction: '朝のまとめ',
  category: 'schedule',
  sessionMode: 'new',
  state: 'active',
}

it('brings a reservation back as it was, from the step that cancelled it last', () => {
  const found = (state: string) => {
    const result = done({ title: '朝のまとめ', rule: daily, state })
    const live = { items: [step('first'), step('again')], tools: { first: result, again: result } }
    return Object.fromEntries(cancelledReservations(live, [], now))
  }
  const reservation = { taskId: 'morning', title: '朝のまとめ' }
  expect(found('active')).toEqual({ again: { ...reservation, undo: 'resume' } })
  expect(found('paused')).toEqual({ again: { ...reservation, undo: 'pause' } })
})

it.each([
  ['it is back', { title: '朝のまとめ', rule: daily, state: 'active' }, [open]],
  [
    'its time has passed',
    { title: 'a', rule: { kind: 'once', start: now - 1 }, state: 'active' },
    [],
  ],
  ['its end has passed', { title: 'a', rule: { ...daily, end: now - 1 }, state: 'active' }, []],
  ['the step is from before', undefined, []],
])('offers nothing when %s', (_when, cancelled, tasks) => {
  const live = { items: [step('cancel')], tools: { cancel: done(cancelled) } }
  expect(cancelledReservations(live, tasks, now).size).toBe(0)
})
