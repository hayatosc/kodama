import { describe, expect, test } from 'vite-plus/test'
import { taskLabel } from '#shared/lib/schedule.js'
import { currentTasks, filterMemories, formatMemoryDate } from './profile.js'
import type { MemoryView, ScheduledTaskView } from '@kodama/agents/protocol'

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

describe('currentTasks', () => {
  test('orders upcoming reservations by next run with paused ones last', () => {
    const tasks = [
      task('a', { nextDue: 300 }),
      task('b', { state: 'paused', nextDue: 100 }),
      task('c', { state: 'completed' }),
      task('d', { nextDue: 200 }),
    ]
    expect(currentTasks(tasks).map((item) => item.taskId)).toEqual(['d', 'a', 'b'])
    expect(tasks.map((item) => item.taskId)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('taskLabel', () => {
  test('uses a preset’s display title instead of its instructions', () => {
    expect(
      taskLabel(
        task('weekly', {
          title: '予約を見直す',
          instruction: 'Run the routine-healthcheck skill.',
        }),
      ),
    ).toBe('予約を見直す')
  })

  test('takes the first line and cuts it to 40 characters', () => {
    expect(taskLabel(task('a', { instruction: '  朝のまとめを送る\n詳しく…' }))).toBe(
      '朝のまとめを送る',
    )
    expect(taskLabel(task('b', { instruction: 'あ'.repeat(41) }))).toBe(`${'あ'.repeat(39)}…`)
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
