/**
 * Checks how the panel writes reservations, the next run, and memory dates, and the memory search.
 *
 * @module
 */

import { describe, expect, test } from 'vite-plus/test'
import {
  currentTasks,
  filterMemories,
  formatMemoryDate,
  formatNextRun,
  formatRule,
  nextRun,
  taskLabel,
} from './profile.js'
import type { MemoryView, ScheduledTaskView } from '@kodama/agents/protocol'

const now = new Date(2026, 10, 25, 9, 30)

function memory(memoryId: string, kind: MemoryView['kind'], content: string): MemoryView {
  return {
    memoryId,
    kind,
    content,
    origin: 'extraction',
    sourceAgentId: 'a',
    pinned: false,
    importance: 0.5,
    observedAt: 0,
    createdAt: 0,
  }
}

function task(taskId: string, extra: Partial<ScheduledTaskView>): ScheduledTaskView {
  return {
    taskId,
    rule: { kind: 'interval', start: 0, every: 3_600_000 },
    instruction: '',
    category: 'schedule',
    sessionMode: 'new',
    state: 'active',
    ...extra,
  }
}

describe('formatRule', () => {
  const cron = (expression: string) =>
    formatRule({ kind: 'cron', start: 0, expression, timezone: 'Asia/Tokyo' }, 'Asia/Tokyo')

  test('writes daily, weekday, and weekly cron rules in words, and keeps the rest', () => {
    expect(cron('0 9 * * *')).toBe('毎日 09:00')
    expect(cron('30 8 * * 1-5')).toBe('平日 08:30')
    expect(cron('0 9 * * 0')).toBe('毎週日曜 09:00')
    expect(cron('*/15 * * * *')).toBe('*/15 * * * *')
    expect(cron('0 9 1 * *')).toBe('0 9 1 * *')
  })

  test('names a cron rule’s time zone when the device is elsewhere, keeping its own time', () => {
    const rule = {
      kind: 'cron' as const,
      start: 0,
      expression: '0 9 * * *',
      timezone: 'Asia/Tokyo',
    }
    expect(formatRule(rule, 'UTC')).toBe('毎日 09:00（Asia/Tokyo）')
  })

  test('writes intervals in their largest whole unit, and a one-time run with its date', () => {
    expect(formatRule({ kind: 'interval', start: 0, every: 90_000 })).toBe('90秒ごと')
    expect(formatRule({ kind: 'interval', start: 0, every: 30 * 60_000 })).toBe('30分ごと')
    expect(formatRule({ kind: 'interval', start: 0, every: 2 * 3_600_000 })).toBe('2時間ごと')
    expect(formatRule({ kind: 'interval', start: 0, every: 86_400_000 })).toBe('1日ごと')
    expect(formatRule({ kind: 'once', start: new Date(2026, 10, 7, 9, 0).getTime() })).toBe(
      '11/7 09:00 に1回',
    )
  })
})

describe('currentTasks and nextRun', () => {
  test('keep active and paused reservations, and find the earliest active next time', () => {
    const tasks = [
      task('a', { nextDue: 300 }),
      task('b', { state: 'paused', nextDue: 100 }),
      task('c', { state: 'completed' }),
      task('d', { nextDue: 200 }),
    ]
    expect(currentTasks(tasks).map((item) => item.taskId)).toEqual(['a', 'b', 'd'])
    expect(nextRun(tasks)).toBe(200)
    expect(nextRun([task('e', {})])).toBeUndefined()
  })
})

describe('taskLabel', () => {
  test('takes the first line and cuts it to 40 characters', () => {
    expect(taskLabel(task('a', { instruction: '  朝のまとめを送る\n詳しく…' }))).toBe(
      '朝のまとめを送る',
    )
    expect(taskLabel(task('b', { instruction: 'あ'.repeat(41) }))).toBe(`${'あ'.repeat(39)}…`)
  })
})

describe('formatNextRun', () => {
  test('writes the time today, 明日 tomorrow, and the date after that', () => {
    expect(formatNextRun(new Date(2026, 10, 25, 23, 0).getTime(), now)).toBe('23:00')
    expect(formatNextRun(new Date(2026, 10, 26, 3, 0).getTime(), now)).toBe('明日 03:00')
    expect(formatNextRun(new Date(2026, 10, 28, 3, 5).getTime(), now)).toBe('11/28 03:05')
  })
})

describe('filterMemories', () => {
  const memories = [
    memory('1', 'fact', '発表は 11/7（木）'),
    memory('2', 'instruction', '出典の URL を付ける'),
  ]

  test('matches the content or the kind word, ignoring case and spaces', () => {
    expect(filterMemories(memories, '  url ').map((item) => item.memoryId)).toEqual(['2'])
    expect(filterMemories(memories, '事実').map((item) => item.memoryId)).toEqual(['1'])
    expect(filterMemories(memories, '')).toHaveLength(2)
    expect(filterMemories(memories, '会議')).toEqual([])
  })
})

describe('formatMemoryDate', () => {
  test('writes the month and day', () => {
    expect(formatMemoryDate(new Date(2026, 9, 30, 12).getTime())).toBe('10/30')
  })
})
